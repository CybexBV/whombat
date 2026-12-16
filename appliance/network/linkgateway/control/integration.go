//go:build linkgateway_integration

package control

// ListenForIntegration uses the test user's socket directory and retains the
// kernel credential check. This entry point is absent from appliance builds.
func ListenForIntegration(path string, uid uint32) (*Server, error) {
	return listen(path, uid)
}
