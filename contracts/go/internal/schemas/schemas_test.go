package schemas

import (
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"
)

func TestDiscriminatorReadsTheExactKey(t *testing.T) {
	for _, c := range []struct {
		data, want string
		ok         bool
	}{
		{`{"t":"ready"}`, "ready", true},
		{`{"t":"ready","T":"incoming"}`, "ready", true},
		{`{"T":"incoming","t":"ready"}`, "ready", true},
		{`{"T":"ready"}`, "", false},
		{`{"t":1}`, "", false},
		{`[]`, "", false},
	} {
		got, err := Discriminator([]byte(c.data), "t")
		if (err == nil) != c.ok || got != c.want {
			t.Errorf("%s: got %q, err %v; want %q, ok %v", c.data, got, err, c.want, c.ok)
		}
	}
}

func TestIntegralToken(t *testing.T) {
	for _, c := range []struct {
		in, want string
		ok       bool
	}{
		{"1", "1", true},
		{"-5", "-5", true},
		{"1.0", "1", true},
		{"1e0", "1", true},
		{"1E2", "100", true},
		{"1e+2", "100", true},
		{"10e-1", "1", true},
		{"0.5e1", "5", true},
		{"120.000", "120", true},
		{"-0.0", "0", true},
		{"0e5", "0", true},
		{"-2.50e1", "-25", true},
		{"1.5", "", false},
		{"1e-1", "", false},
		{"15e-1", "", false},
		{"1e40", "", false},
		{"1e999999999999", "", false},
		{"1e-999999999999", "", false},
	} {
		got, ok := integralToken(c.in)
		if ok != c.ok || got != c.want {
			t.Errorf("%s: got %q, %v; want %q, %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestDecodeTakesIntegralSpellingsForIntegers(t *testing.T) {
	type drain struct {
		T            string `json:"t"`
		RetryAfterMs int64  `json:"retryAfterMs"`
	}
	for _, c := range []struct {
		data string
		want int64
	}{
		{`{"t":"drain","retryAfterMs":5000}`, 5000},
		{`{"t":"drain","retryAfterMs":5000.0}`, 5000},
		{`{"t":"drain","retryAfterMs":5e3}`, 5000},
		{`{"t":"drain","retryAfterMs":-0.0}`, 0},
	} {
		var v drain
		if err := Decode("RelayDrain", []byte(c.data), &v); err != nil {
			t.Errorf("%s: %v", c.data, err)
			continue
		}
		if v.RetryAfterMs != c.want {
			t.Errorf("%s: got %d, want %d", c.data, v.RetryAfterMs, c.want)
		}
	}
	var v drain
	if err := Decode("RelayDrain", []byte(`{"t":"drain","retryAfterMs":5.5}`), &v); err == nil {
		t.Errorf("5.5 decoded as %d", v.RetryAfterMs)
	}
}

func TestStripReachesIntegersBehindPointersSlicesAndMaps(t *testing.T) {
	type inner struct {
		N *uint16 `json:"n"`
	}
	type outer struct {
		List []int            `json:"list"`
		ByID map[string]inner `json:"byId"`
	}
	var raw any
	dec := json.NewDecoder(strings.NewReader(`{"list":[1.0,2e0],"byId":{"a":{"n":3.00,"x":1}},"extra":true}`))
	dec.UseNumber()
	if err := dec.Decode(&raw); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(strip(raw, reflect.TypeOf(&outer{})))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != `{"byId":{"a":{"n":3}},"list":[1,2]}` {
		t.Errorf("stripped to %s", data)
	}
}

func TestNamesIsSortedAndDoesNotCompile(t *testing.T) {
	compiledMu.Lock()
	before := len(compiled)
	compiledMu.Unlock()

	names := Names()
	if len(names) == 0 {
		t.Fatal("Names() returned empty slice")
	}
	if !slices.IsSorted(names) {
		t.Error("Names() is not sorted")
	}

	compiledMu.Lock()
	after := len(compiled)
	compiledMu.Unlock()
	if after != before {
		t.Errorf("Names() compiled %d schemas, want 0", after-before)
	}

	// Mutating the returned slice must not affect subsequent calls.
	orig := names[0]
	names[0] = "mutated"
	if Names()[0] != orig {
		t.Error("Names() returned shared backing slice")
	}
}

func TestAllSchemasCompile(t *testing.T) {
	names := Names()
	if len(names) < 100 {
		t.Fatalf("expected hundreds of embedded schemas, got %d", len(names))
	}
	for _, n := range names {
		s, err := schemaFor(n)
		if err != nil {
			t.Errorf("schema %q failed to compile: %v", n, err)
		}
		if s == nil {
			t.Errorf("schema %q compiled to nil", n)
		}
	}
	if _, err := schemaFor("DoesNotExistSchema"); err == nil {
		t.Error("expected error for unknown schema")
	}
}

func TestConcurrentCompileAndValidate(t *testing.T) {
	names := Names()
	subset := names
	if len(subset) > 32 {
		subset = names[:32]
	}
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			_ = Names()
			for i := 0; i < len(subset); i++ {
				n := subset[(i+id)%len(subset)]
				if _, err := schemaFor(n); err != nil {
					t.Errorf("concurrent compile %q: %v", n, err)
				}
			}
			_ = Validate("RelayDrain", []byte(`{"t":"drain","retryAfterMs":5000}`))
			_ = Validate("NoSuchSchema", []byte(`{}`))
		}(g)
	}
	wg.Wait()
}

func TestBoundedPrintRegexpEquivalence(t *testing.T) {
	// Exhaustive single-codepoint check across the entire Unicode space (0..0x10FFFF).
	singlePat := `^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Z}]| ){1,1}$`
	fast, ok := parseBoundedPrint(singlePat)
	if !ok {
		t.Fatalf("parseBoundedPrint failed on %s", singlePat)
	}
	if fast.String() != singlePat {
		t.Errorf("String() = %q, want %q", fast.String(), singlePat)
	}
	std := regexp.MustCompile(singlePat)
	for r := rune(0); r <= utf8.MaxRune; r++ {
		if r >= 0xD800 && r <= 0xDFFF {
			// Surrogates are not valid UTF-8, handled separately below.
			if isPrintOrSpace(r) || isPrintNoSpace(r) {
				t.Fatalf("surrogate U+%04X accepted by fast path", r)
			}
			continue
		}
		s := string(r)
		if got, want := fast.MatchString(s), std.MatchString(s); got != want {
			t.Fatalf("U+%04X (%q): fast=%v, regexp=%v", r, s, got, want)
		}
	}

	// Multi-rune cases across bounds, spaces, NBSP, format/control chars, emoji, and invalid UTF-8.
	bounds := [][2]int{{0, 0}, {0, 1}, {0, 4}, {1, 1}, {1, 4}, {2, 5}}
	samples := []string{
		"",
		" ",
		"a",
		"ab",
		"a b",
		"a  b",
		"abcde",
		"abcdef",
		"héllo",
		"👍",
		"a👍b",
		"👨‍👩‍👧‍👦", // contains U+200D ZWJ (Cf)
		"\t",
		"\n",
		"\r",
		"a\nb",
		"a\x00b",
		"a\x7fb",
		"\u00a0", // NBSP (Zs)
		"a\u00a0b",
		"\u2028",                         // Line Separator (Zl)
		"\u2029",                         // Paragraph Separator (Zp)
		"\u3000",                         // Ideographic Space (Zs)
		"\u200b",                         // Zero Width Space (Cf)
		"\u202e",                         // RTL Override (Cf)
		"\ufeff",                         // BOM (Cf)
		"\u0085",                         // NEL (Cc)
		string([]byte{0xed, 0xa0, 0x80}), // WTF-8 encoded surrogate U+D800 (invalid UTF-8 -> 3x U+FFFD)
		string([]byte{0xff, 0xfe}),       // invalid UTF-8 bytes
	}
	for _, b := range bounds {
		pat := fmt.Sprintf(`^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Z}]| ){%d,%d}$`, b[0], b[1])
		re, ok := parseBoundedPrint(pat)
		if !ok {
			t.Fatalf("parseBoundedPrint failed on %s", pat)
		}
		stdRe := regexp.MustCompile(pat)
		for _, s := range samples {
			if got, want := re.MatchString(s), stdRe.MatchString(s); got != want {
				t.Errorf("%s on %q: fast=%v, regexp=%v", pat, s, got, want)
			}
		}
	}

	// Trimmed bounded print equivalence.
	for _, mid := range []int{0, 1, 3, 62} {
		pat := fmt.Sprintf(`^[^\p{Cc}\p{Cf}\p{Cs}\p{Z}](?:(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Z}]| ){0,%d}[^\p{Cc}\p{Cf}\p{Cs}\p{Z}])?$`, mid)
		re, ok := parseTrimmedBoundedPrint(pat)
		if !ok {
			t.Fatalf("parseTrimmedBoundedPrint failed on %s", pat)
		}
		stdRe := regexp.MustCompile(pat)
		for _, s := range append(samples, " a", "a ", " a ", "a b c") {
			if got, want := re.MatchString(s), stdRe.MatchString(s); got != want {
				t.Errorf("%s on %q: fast=%v, regexp=%v", pat, s, got, want)
			}
		}
	}

	// Invalid repeat count must not match the fast path (fall through to regexp error).
	if _, ok := parseBoundedPrint(`^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Z}]| ){5,2}$`); ok {
		t.Error("parseBoundedPrint accepted min > max")
	}
	if _, err := compileRegexp(`^(?:[^\p{Cc}\p{Cf}\p{Cs}\p{Z}]| ){5,2}$`); err == nil {
		t.Error("compileRegexp accepted min > max")
	}
}

func TestCompileRegexpInterning(t *testing.T) {
	p := `^[A-Za-z0-9_-]+$`
	r1, err := compileRegexp(p)
	if err != nil {
		t.Fatal(err)
	}
	r2, err := compileRegexp(p)
	if err != nil {
		t.Fatal(err)
	}
	if r1 != r2 {
		t.Error("compileRegexp did not intern identical regexps")
	}
}
