//go:build linkgateway_integration

package peer

// LoopbackForIntegration reaches the test phone on its ephemeral port.
// This entry point is absent from appliance builds.
func LoopbackForIntegration(link Link, port uint16) (*Client, error) {
	return newClient(link, 0, clientOptions{port: port, loopbackOK: true})
}
