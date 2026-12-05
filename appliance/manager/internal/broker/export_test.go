package broker

// SetBeforeDial sets the hook between Bind's look at the path and its dial.
func SetBeforeDial(f func()) { beforeDial = f }

// RuntimeTablePaths are the runtime's routes registered from a table (feedback, shared links, team reports, passkeys,
// the own address's forwards), so the caller test covers a route added to one of them.
func RuntimeTablePaths() []string {
	var paths []string
	for p := range feedbackRoutes {
		paths = append(paths, p)
	}
	for _, routes := range []map[string]shareRoute{shareRoutes, teamReportRoutes, passkeyRoutes, ownAddressForwards} {
		for p := range routes {
			paths = append(paths, p)
		}
	}
	return paths
}
