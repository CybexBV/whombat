package linkspaces

import (
	"strings"
	"testing"

	"github.com/CybexBV/whombat/contracts/go/device"
)

var token = strings.Repeat("A", 43)

var (
	head = `{"repo":{"id":"lbr_0123456789abcdefghijklmnop","url":"https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/"},` +
		`"user":"lbr_0123456789abcdefghijklmnop","token":"` + token + `","expiresAt":1765400000,"readOnly":false,` +
		`"quotaBytes":50000000000,"usedBytes":1200000000,"trashBytes":0,"others":[`
	home  = `{"id":"lbb_0123456789abcdefghijklmnop","url":"https://api.example.com/v1/link-backup/b/lbb_0123456789abcdefghijklmnop/","kind":"blobs","deviceName":"House","boxKind":"homebox","bytes":9007199254740991,"lastWriteAt":null}`
	later = `{"id":"later","boxKind":"made_up_kind","more":{"a":1}}`
)

func TestLeavesOutSpacesOfAnUnknownKind(t *testing.T) {
	for name, list := range map[string][]string{
		"first": {later, home}, "last": {home, later}, "twice": {later, home, later}, "only": {later},
	} {
		sent := []byte(head + strings.Join(list, ",") + "]}")
		if _, err := device.ParseBackupAccessResponse(sent); err == nil {
			t.Fatalf("%s: the contract takes an unknown kind, so this package isn't needed", name)
		}
		a, err := device.ParseBackupAccessResponse(Known(sent))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		want := len(list) - strings.Count(strings.Join(list, ""), "made_up_kind")
		if len(a.Others) != want || a.QuotaBytes != 50_000_000_000 || a.Token == "" {
			t.Fatalf("%s: %+v", name, a)
		}
		if want == 1 && a.Others[0].Bytes != 9007199254740991 {
			t.Fatalf("%s: %d bytes", name, a.Others[0].Bytes)
		}
	}
}

// What the box knows, and what is wrong in another way, goes on unchanged: the contract decides about it.
func TestLeavesEverythingElseAsItIs(t *testing.T) {
	for _, sent := range []string{
		head + home + "]}", head + "]}", head + `{"boxKind":7}]}`, head + `{"boxKind":null}]}`,
		head + `{"boxKind":"homebox","BoxKind":"made_up_kind"}]}`, head + `{"boxKind":"made_up_kind","boxKind":null}]}`,
		head + `{"BoxKind":"made_up_kind"}]}`, head + `{"boxKind":""}]}`, head + `"x"]}`,
		`{"others":null}`, `{"others":{}}`, `{}`, `[]`, `nope`, ``,
	} {
		if got := string(Known([]byte(sent))); got != sent {
			t.Fatalf("%q became %q", sent, got)
		}
	}
}
