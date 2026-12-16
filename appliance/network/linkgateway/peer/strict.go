package peer

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"strings"
	"unicode/utf8"
)

// maxDepth bounds how deep a message may nest; the deepest valid one has 3
// levels.
const maxDepth = 8

// decodeStrict decodes one JSON object into v (a pointer to a struct) the way
// the contract reads every message: no unknown or differently cased field, no
// duplicate, no null, no trailing data, and every field without omitempty
// present. encoding/json alone accepts all of those quietly.
func decodeStrict(data []byte, v any) error {
	// encoding/json silently replaces invalid bytes inside strings.
	if !utf8.Valid(data) {
		return errors.New("invalid UTF-8 in the message")
	}
	if err := checkTokens(data); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	var tree any
	if err := json.Unmarshal(data, &tree); err != nil {
		return err
	}
	return checkFields(reflect.TypeOf(v).Elem(), tree, "")
}

// checkTokens refuses duplicate keys, nulls, deep nesting and anything after
// the first value.
func checkTokens(data []byte) error {
	type frame struct {
		object, wantKey bool
		seen            map[string]bool
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var stack []*frame
	values := 0
	done := func() {
		if n := len(stack); n > 0 && stack[n-1].object {
			stack[n-1].wantKey = true
		} else if n == 0 {
			values++
		}
	}
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if values > 0 {
			return errors.New("data after the message")
		}
		if n := len(stack); n > 0 && stack[n-1].object && stack[n-1].wantKey {
			if d, ok := tok.(json.Delim); ok && d == '}' {
				stack = stack[:n-1]
				done()
				continue
			}
			key, _ := tok.(string)
			if stack[n-1].seen[key] {
				return fmt.Errorf("%q appears twice", key)
			}
			stack[n-1].seen[key] = true
			stack[n-1].wantKey = false
			continue
		}
		switch t := tok.(type) {
		case json.Delim:
			switch t {
			case '{', '[':
				if len(stack) >= maxDepth {
					return errors.New("nested too deep")
				}
				stack = append(stack, &frame{object: t == '{', wantKey: t == '{', seen: map[string]bool{}})
				continue
			case ']':
				stack = stack[:len(stack)-1]
			}
		case nil:
			return errors.New("null isn't a value here")
		}
		done()
	}
	if values != 1 {
		return errors.New("not one message")
	}
	return nil
}

// checkFields walks the decoded tree next to the struct type: each object's
// keys must be the exact field names, and every field without omitempty must
// be there.
func checkFields(t reflect.Type, tree any, path string) error {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct {
		return nil
	}
	obj, ok := tree.(map[string]any)
	if !ok {
		return fmt.Errorf("%s isn't an object", label(path))
	}
	known := map[string]bool{}
	for i := range t.NumField() {
		f := t.Field(i)
		name, opts, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "" || name == "-" {
			continue
		}
		known[name] = true
		value, present := obj[name]
		if !present {
			if !strings.Contains(opts, "omitempty") {
				return fmt.Errorf("%s is missing", label(path+"."+name))
			}
			continue
		}
		if err := checkFields(f.Type, value, path+"."+name); err != nil {
			return err
		}
	}
	for key := range obj {
		if !known[key] {
			return fmt.Errorf("%s isn't a field", label(path+"."+key))
		}
	}
	return nil
}

func label(path string) string {
	if path == "" {
		return "the message"
	}
	return strings.TrimPrefix(path, ".")
}
