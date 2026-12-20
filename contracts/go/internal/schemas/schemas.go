// Package schemas validates JSON against the embedded JSON Schema exported from the Zod contracts.
package schemas

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

//go:embed json/*.json
var files embed.FS

// IDPrefix is the `$id` prefix of every exported schema.
const IDPrefix = "https://schemas.whombat.com/contracts/"

type schemaEntry struct {
	once   sync.Once
	schema *jsonschema.Schema
	err    error
}

type regexpEntry struct {
	re  jsonschema.Regexp
	err error
}

var (
	namesOnce  sync.Once
	knownNames []string
	knownSet   map[string]struct{}
	namesErr   error

	compiledMu sync.Mutex
	compiled   = make(map[string]*schemaEntry)

	regexpMu    sync.RWMutex
	regexpCache = make(map[string]regexpEntry)
)

func initNames() {
	namesOnce.Do(func() {
		entries, err := files.ReadDir("json")
		if err != nil {
			namesErr = err
			return
		}
		names := make([]string, 0, len(entries))
		set := make(map[string]struct{}, len(entries))
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
				continue
			}
			n := strings.TrimSuffix(e.Name(), ".json")
			names = append(names, n)
			set[n] = struct{}{}
		}
		sort.Strings(names)
		knownNames = names
		knownSet = set
	})
}

type embedLoader struct{}

func (embedLoader) Load(rawURL string) (any, error) {
	rel, ok := strings.CutPrefix(rawURL, IDPrefix)
	if !ok || strings.Contains(rel, "/") || !strings.HasSuffix(rel, ".json") {
		return nil, fmt.Errorf("unexpected schema reference %q", rawURL)
	}
	data, err := files.ReadFile("json/" + rel)
	if err != nil {
		return nil, err
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", rel, err)
	}
	return doc, nil
}

// compileOne compiles a single embedded schema using a throwaway Compiler so the
// unmarshaled JSON AST is reclaimed as soon as compilation finishes.
func compileOne(name string) (*jsonschema.Schema, error) {
	c := jsonschema.NewCompiler()
	c.DefaultDraft(jsonschema.Draft2020)
	c.UseLoader(embedLoader{})
	c.UseRegexpEngine(compileRegexp)
	s, err := c.Compile(IDPrefix + name + ".json")
	if err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return s, nil
}

func schemaFor(name string) (*jsonschema.Schema, error) {
	initNames()
	if namesErr != nil {
		return nil, namesErr
	}
	if _, ok := knownSet[name]; !ok {
		return nil, fmt.Errorf("unknown schema %q", name)
	}
	compiledMu.Lock()
	entry, ok := compiled[name]
	if !ok {
		entry = &schemaEntry{}
		compiled[name] = entry
	}
	compiledMu.Unlock()

	entry.once.Do(func() {
		entry.schema, entry.err = compileOne(name)
	})
	return entry.schema, entry.err
}

const (
	boundedPrintPrefix        = `^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Z}]| ){`
	boundedPrintSuffix        = `}$`
	trimmedBoundedPrintPrefix = `^[^\p{Cc}\p{Cf}\p{Cs}\p{Z}](?:(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Z}]| ){0,`
	trimmedBoundedPrintSuffix = `}[^\p{Cc}\p{Cf}\p{Cs}\p{Z}])?$`
)

// compileRegexp returns a fast-path matcher for repeated printable-length patterns
// (whose unrolled Unicode character classes otherwise bloat RE2 programs) and interns
// every other compiled regexp across schemas.
func compileRegexp(pattern string) (jsonschema.Regexp, error) {
	if re, ok := parseBoundedPrint(pattern); ok {
		return re, nil
	}
	if re, ok := parseTrimmedBoundedPrint(pattern); ok {
		return re, nil
	}
	regexpMu.RLock()
	entry, ok := regexpCache[pattern]
	regexpMu.RUnlock()
	if ok {
		return entry.re, entry.err
	}
	compiled, err := regexp.Compile(pattern)
	var re jsonschema.Regexp
	if err == nil {
		re = compiled
	}
	regexpMu.Lock()
	if existing, ok := regexpCache[pattern]; ok {
		regexpMu.Unlock()
		return existing.re, existing.err
	}
	regexpCache[pattern] = regexpEntry{re: re, err: err}
	regexpMu.Unlock()
	return re, err
}

func parseNonNegInt(s string) (int, bool) {
	if s == "" {
		return 0, false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
	}
	v, err := strconv.Atoi(s)
	if err != nil || v < 0 {
		return 0, false
	}
	return v, true
}

func isPrintNoSpace(r rune) bool {
	if r < 0x80 {
		return r > 0x20 && r <= 0x7e
	}
	return !unicode.Is(unicode.Cc, r) &&
		!unicode.Is(unicode.Cf, r) &&
		!unicode.Is(unicode.Cs, r) &&
		!unicode.Is(unicode.Z, r)
}

func isPrintOrSpace(r rune) bool {
	if r < 0x80 {
		return r >= 0x20 && r <= 0x7e
	}
	return !unicode.Is(unicode.Cc, r) &&
		!unicode.Is(unicode.Cf, r) &&
		!unicode.Is(unicode.Cs, r) &&
		!unicode.Is(unicode.Z, r)
}

type boundedPrintRegexp struct {
	raw string
	min int
	max int
}

func (r boundedPrintRegexp) String() string { return r.raw }

func (r boundedPrintRegexp) MatchString(s string) bool {
	if len(s) < r.min {
		return false
	}
	n := 0
	for _, ch := range s {
		n++
		if n > r.max || !isPrintOrSpace(ch) {
			return false
		}
	}
	return n >= r.min
}

func parseBoundedPrint(pattern string) (boundedPrintRegexp, bool) {
	body, ok := strings.CutPrefix(pattern, boundedPrintPrefix)
	if !ok {
		return boundedPrintRegexp{}, false
	}
	body, ok = strings.CutSuffix(body, boundedPrintSuffix)
	if !ok {
		return boundedPrintRegexp{}, false
	}
	minStr, maxStr, ok := strings.Cut(body, ",")
	if !ok {
		return boundedPrintRegexp{}, false
	}
	min, ok := parseNonNegInt(minStr)
	if !ok {
		return boundedPrintRegexp{}, false
	}
	max, ok := parseNonNegInt(maxStr)
	if !ok || max < min {
		return boundedPrintRegexp{}, false
	}
	return boundedPrintRegexp{raw: pattern, min: min, max: max}, true
}

type trimmedBoundedPrintRegexp struct {
	raw string
	mid int
}

func (r trimmedBoundedPrintRegexp) String() string { return r.raw }

func (r trimmedBoundedPrintRegexp) MatchString(s string) bool {
	if len(s) == 0 {
		return false
	}
	maxRunes := r.mid + 2
	n := 0
	var last rune
	for _, ch := range s {
		n++
		if n > maxRunes {
			return false
		}
		if n == 1 {
			if !isPrintNoSpace(ch) {
				return false
			}
		} else if !isPrintOrSpace(ch) {
			return false
		}
		last = ch
	}
	return n > 0 && isPrintNoSpace(last)
}

func parseTrimmedBoundedPrint(pattern string) (trimmedBoundedPrintRegexp, bool) {
	body, ok := strings.CutPrefix(pattern, trimmedBoundedPrintPrefix)
	if !ok {
		return trimmedBoundedPrintRegexp{}, false
	}
	body, ok = strings.CutSuffix(body, trimmedBoundedPrintSuffix)
	if !ok {
		return trimmedBoundedPrintRegexp{}, false
	}
	mid, ok := parseNonNegInt(body)
	if !ok {
		return trimmedBoundedPrintRegexp{}, false
	}
	return trimmedBoundedPrintRegexp{raw: pattern, mid: mid}, true
}

// Names lists the embedded schemas in sorted order without compiling them.
func Names() []string {
	initNames()
	out := make([]string, len(knownNames))
	copy(out, knownNames)
	return out
}

// Validate checks that data is one JSON value valid against the named schema.
func Validate(name string, data []byte) error {
	s, err := schemaFor(name)
	if err != nil {
		return err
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
