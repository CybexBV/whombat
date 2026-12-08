// Package schemas validates JSON against the embedded JSON Schema exported from the Zod contracts.
package schemas

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

//go:embed json/*.json
var files embed.FS

// IDPrefix is the `$id` prefix of every exported schema.
const IDPrefix = "https://schemas.whombat.com/contracts/"

var (
	once     sync.Once
	compiled map[string]*jsonschema.Schema
	loadErr  error
)

func load() {
	c := jsonschema.NewCompiler()
	c.DefaultDraft(jsonschema.Draft2020)
	entries, err := files.ReadDir("json")
	if err != nil {
		loadErr = err
		return
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		data, err := files.ReadFile("json/" + e.Name())
		if err != nil {
			loadErr = err
			return
		}
		doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
		if err != nil {
			loadErr = fmt.Errorf("%s: %w", e.Name(), err)
			return
		}
		if err := c.AddResource(IDPrefix+e.Name(), doc); err != nil {
			loadErr = err
			return
		}
		names = append(names, strings.TrimSuffix(e.Name(), ".json"))
	}
	compiled = make(map[string]*jsonschema.Schema, len(names))
	for _, n := range names {
		s, err := c.Compile(IDPrefix + n + ".json")
		if err != nil {
			loadErr = fmt.Errorf("%s: %w", n, err)
			return
		}
		compiled[n] = s
	}
}

// Names lists the embedded schemas.
func Names() []string {
	once.Do(load)
	out := make([]string, 0, len(compiled))
	for n := range compiled {
		out = append(out, n)
	}
	return out
}

// Validate checks that data is one JSON value valid against the named schema.
func Validate(name string, data []byte) error {
	once.Do(load)
	if loadErr != nil {
		return loadErr
	}
	s, ok := compiled[name]
	if !ok {
		return fmt.Errorf("unknown schema %q", name)
	}
	inst, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		return fmt.Errorf("%s: invalid JSON: %w", name, err)
	}
	if err := s.Validate(inst); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

// Decode validates data against the named schema, drops object members v's type doesn't declare (exact-case
// match on the json tags, CT-14: tolerant wire objects strip unknown members; strict objects were already
// refused by the schema), then unmarshals into v. Stripping first keeps encoding/json's case-insensitive
// matching from letting an unknown `KID` shadow `kid`.
func Decode(name string, data []byte, v any) error {
	if err := Validate(name, data); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var raw any
	if err := dec.Decode(&raw); err != nil {
		return err
	}
	stripped, err := json.Marshal(strip(raw, reflect.TypeOf(v)))
	if err != nil {
		return err
	}
	return json.Unmarshal(stripped, v)
}

// Discriminator reads the string member named key from the JSON object data, matching the key exactly. A union's
// variant is picked this way because encoding/json matches struct tags case-insensitively: a tolerated extra `T`
// beside `t` would otherwise decide the variant instead of `t`.
func Discriminator(data []byte, key string) (string, error) {
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(data, &obj); err != nil {
		return "", err
	}
	raw, ok := obj[key]
	if !ok {
		return "", fmt.Errorf("missing %q", key)
	}
	var tag string
	if err := json.Unmarshal(raw, &tag); err != nil {
		return "", fmt.Errorf("%q: %w", key, err)
	}
	return tag, nil
}

var rawMessage = reflect.TypeOf(json.RawMessage(nil))

// strip removes members that t (a struct, possibly behind pointers/slices/maps) doesn't declare, recursively, and
// writes integral numbers bound for an integer field as plain integers.
func strip(v any, t reflect.Type) any {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t == rawMessage {
		return v
	}
	switch t.Kind() {
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		// JSON Schema and TypeScript take 1.0 and 1e2 as integers; encoding/json refuses them for an int, so the
		// raw token is rewritten as the same integer. A number with a fraction stays as it is and is refused.
		if n, ok := v.(json.Number); ok {
			if i, ok := integralToken(string(n)); ok {
				return json.Number(i)
			}
		}
		return v
	case reflect.Map:
		obj, ok := v.(map[string]any)
		if !ok {
			return v
		}
		out := make(map[string]any, len(obj))
		for k, x := range obj {
			out[k] = strip(x, t.Elem())
		}
		return out
	case reflect.Struct:
		obj, ok := v.(map[string]any)
		if !ok {
			return v
		}
		out := make(map[string]any, len(obj))
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
			if name == "" || name == "-" {
				continue
			}
			if val, ok := obj[name]; ok {
				out[name] = strip(val, f.Type)
			}
		}
		return out
	case reflect.Slice:
		arr, ok := v.([]any)
		if !ok {
			return v
		}
		out := make([]any, len(arr))
		for i, x := range arr {
			out[i] = strip(x, t.Elem())
		}
		return out
	}
	return v
}

// ValidateValue marshals v and validates the result against the named schema.
func ValidateValue(name string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return Validate(name, data)
}

// maxIntegerDigits is more digits than any Go integer holds; a longer integer is left for encoding/json to refuse.
const maxIntegerDigits = 40

// integralToken rewrites a JSON number token whose value is a whole number (1.0, 1e2, 10e-1, -0.0) as a plain
// integer token (1, 100, 1, 0). ok is false for a number with a fraction, or one too long for any Go integer.
func integralToken(s string) (string, bool) {
	neg := strings.HasPrefix(s, "-")
	if neg {
		s = s[1:]
	}
	mant, expText, hasExp := strings.Cut(strings.ToLower(s), "e")
	exp := 0
	if hasExp {
		e, err := strconv.Atoi(expText)
		// Bounded so the arithmetic below can't overflow; such an exponent can't make a Go integer anyway.
		if err != nil || e > 1<<20 || e < -(1<<20) {
			return "", false
		}
		exp = e
	}
	whole, frac, _ := strings.Cut(mant, ".")
	digits := whole + frac
	point := len(whole) + exp // digits[:point] is the integer part
	trimmed := strings.TrimLeft(digits, "0")
	point -= len(digits) - len(trimmed)
	digits = strings.TrimRight(trimmed, "0")
	if digits == "" {
		return "0", true
	}
	if point < len(digits) || point > maxIntegerDigits {
		return "", false
	}
	out := digits + strings.Repeat("0", point-len(digits))
	if neg {
		out = "-" + out
	}
	return out, true
}
