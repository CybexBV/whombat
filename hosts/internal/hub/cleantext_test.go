package hub

import (
	"testing"
	"unicode/utf8"
)

// cleanText's limit is in bytes and never splits a character.
func TestCleanTextCutsOnCharacterBoundary(t *testing.T) {
	for _, c := range []struct {
		in   string
		n    int
		want string
	}{
		{"abc", 5, "abc"},
		{"abcdef", 3, "abc"},
		{"ab€", 4, "ab"},  // € is 3 bytes: 2+3 > 4
		{"ab€", 5, "ab€"}, // fits exactly
		{"aé", 2, "a"},    // é is 2 bytes
		{"x🙂y", 4, "x"},   // the emoji is 4 bytes
		{"x🙂y", 5, "x🙂"},
		{"€€", 2, ""},          // no whole character fits
		{"a\x00b​c", 3, "abc"}, // unprintable characters go first
		{"ab\xffcd", 4, "ab"},  // an invalid byte becomes U+FFFD (3 bytes)
	} {
		got := cleanText(c.in, c.n)
		if got != c.want {
			t.Errorf("cleanText(%q, %d) = %q, want %q", c.in, c.n, got, c.want)
		}
		if !utf8.ValidString(got) || len(got) > c.n {
			t.Errorf("cleanText(%q, %d) = %q: invalid or over the limit", c.in, c.n, got)
		}
	}
}
