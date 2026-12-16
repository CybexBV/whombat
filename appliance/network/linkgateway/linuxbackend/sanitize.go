package linuxbackend

import (
	"fmt"
	"regexp"
	"strings"
)

var (
	groupedCodeRe = regexp.MustCompile(`(?i)\b[0-9a-f]{4}(?:[\s-]+[0-9a-f]{4}){3,}\b`)
	longHexRe     = regexp.MustCompile(`(?i)\b[0-9a-f]{16,}\b`)
	macRe         = regexp.MustCompile(`(?i)\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b`)
	ipv4Re        = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}(?:/\d{1,2})?\b`)
	ipv6Re        = regexp.MustCompile(`(?i)(?:\b(?:[0-9a-f]{1,4}:){1,7}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?|::[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6}|\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4})(?:%[a-z0-9_.-]+)?(?:/\d{1,3})?`)
)

// SanitizeText strips credentials, IP addresses, MAC addresses and control
// characters from error or log messages while keeping operational diagnostics.
func SanitizeText(s string) string {
	s = macRe.ReplaceAllString(s, "<mac>")
	s = ipv4Re.ReplaceAllString(s, "<ip>")
	s = ipv6Re.ReplaceAllString(s, "<ip>")
	s = groupedCodeRe.ReplaceAllString(s, "<redacted>")
	s = longHexRe.ReplaceAllString(s, "<redacted>")

	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f:
			continue
		default:
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

func sanitizeErrText(err error) string {
	if err == nil {
		return ""
	}
	return SanitizeText(err.Error())
}

func sanitizeErr(op string, err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("linuxbackend: %s: %s", op, sanitizeErrText(err))
}
