package protocol

import "slices"

// RelayDoorClass is a door stream's class (4.3): web or acme. Since 4.29 a control hello's Accepts is a
// []RelayAcceptClass, which also takes "open"; RelayDoorClass is that type under its earlier name, so code that compares
// Accepts with RelayDoorClassWeb keeps working. TypeScript keeps RelayDoorClass as the two door classes alone.
type RelayDoorClass = RelayAcceptClass

const (
	RelayDoorClassWeb  = RelayAcceptClassWeb
	RelayDoorClassAcme = RelayAcceptClassAcme
)

// RelayDoorClassValues lists the door classes (not "open", which is no stream's class).
var RelayDoorClassValues = []RelayDoorClass{RelayDoorClassWeb, RelayDoorClassAcme}

// RelayHelloRoute is which admission a hello asks for (4.29): RelayHelloRouteTicket (verify the ticket, as for every
// hello before the open route) or RelayHelloRouteOpen (the open route: no ticket, a box's PeerId in To).
type RelayHelloRoute string

const (
	RelayHelloRouteTicket RelayHelloRoute = "ticket"
	RelayHelloRouteOpen   RelayHelloRoute = "open"
)

// RelayHelloError is why CheckRelayHello refused a hello; Close is the relay close code.
type RelayHelloError struct {
	Close  int
	Reason string
}

func (e *RelayHelloError) Error() string { return "relay hello: " + e.Reason }

// CloseCode is the relay close code for the refusal (4400 or 4401).
func (e *RelayHelloError) CloseCode() int { return e.Close }

// CheckRelayHello is the relay's first look at a parsed hello, before any ticket is verified, exactly like
// relayHelloRoute in @whombat/protocol: both Ticket and To → 4400; neither → 4401; To alone → the open route, which
// must name interactive or bulk and carry no Session, Standby or Accepts (else 4400), because an open stream is only
// ever a client's. Everything else about a ticketed hello is checked as before, with its ticket.
func CheckRelayHello(h *RelayHello) (RelayHelloRoute, error) {
	bad := func(code int, reason string) (RelayHelloRoute, error) {
		return "", &RelayHelloError{Close: code, Reason: reason}
	}
	switch {
	case h.Ticket != nil && h.To != nil:
		return bad(RelayCloseBadHello, "ticket and to")
	case h.Ticket != nil:
		return RelayHelloRouteTicket, nil
	case h.To == nil:
		return bad(RelayCloseBadTicket, "no ticket")
	case !clientClass(h.Class):
		return bad(RelayCloseBadHello, "open hello of a door class")
	case h.Session != nil || h.Standby != nil || h.Accepts != nil:
		return bad(RelayCloseBadHello, "open hello of a box")
	}
	return RelayHelloRouteOpen, nil
}

func clientClass(c RelayStreamClass) bool {
	return slices.Contains(RelayClassValues, RelayClass(c))
}

// openStreamValid holds the rules an open stream's members keep (4.29), the same for incoming and a standby ready:
// Open only with a session of class interactive or bulk and with Src; Origin only with Open.
func openStreamValid(session *string, class *RelayStreamClass, src *string, open *bool, origin *string) bool {
	if open == nil {
		return origin == nil
	}
	return session != nil && class != nil && clientClass(*class) && src != nil
}

// RelayIncomingValid reports whether m keeps the rules across its members (4.29), like relayIncomingValid in
// @whombat/protocol. A box drops a stream that breaks them rather than guess what it is.
func RelayIncomingValid(m *RelayIncoming) bool {
	return openStreamValid(&m.Session, &m.Class, m.Src, m.Open, m.Origin)
}

// RelayReadyValid reports whether m keeps the rules across its members (4.29), like relayReadyValid in
// @whombat/protocol: a plain ready has neither Open nor Origin; a standby assignment of an open stream keeps the
// rules of an open incoming.
func RelayReadyValid(m *RelayReady) bool {
	return openStreamValid(m.Session, m.Class, m.Src, m.Open, m.Origin)
}
