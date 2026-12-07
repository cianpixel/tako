package p2p

import "testing"

func TestExistingServeRoutesOnlyAcceptMatchingTakoProxy(t *testing.T) {
	raw := []byte(`{"TCP":{"443":{"HTTPS":true},"8443":{"HTTPS":false}},"Web":{"pc.tail.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47821"},"/other":{"Proxy":"http://127.0.0.1:9000"},"/nested":{"Proxy":"http://127.0.0.1:47821/private"}}},"pc.tail.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47821"}}},"evil.example:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47821"}}}}}`)
	routes := existingServeRoutes(raw, "http://127.0.0.1:47821")
	if len(routes) != 1 || routes[0].URL != "wss://pc.tail.ts.net/tako-route" || routes[0].Kind != "tailscale" {
		t.Fatalf("unexpected HTTPS routes: %+v", routes)
	}
	if routes := existingServeRoutes(raw, "http://127.0.0.1:47822"); len(routes) != 0 {
		t.Fatalf("unrelated daemon port admitted: %+v", routes)
	}
}

func TestExistingServeRoutesSkipFunnelAndKeepMountPath(t *testing.T) {
	raw := []byte(`{"TCP":{"443":{"HTTPS":true}},"Web":{"pc.tail.ts.net:443":{"Handlers":{"/tako-connect/":{"Proxy":"http://localhost:47821"}}}}}`)
	routes := existingServeRoutes(raw, "http://127.0.0.1:47821")
	if len(routes) != 1 || routes[0].URL != "wss://pc.tail.ts.net/tako-connect/tako-route" {
		t.Fatalf("mount lost: %+v", routes)
	}
	raw = []byte(`{"TCP":{"443":{"HTTPS":true}},"AllowFunnel":{"pc.tail.ts.net:443":true},"Web":{"pc.tail.ts.net:443":{"Handlers":{"/":{"Proxy":"http://localhost:47821"}}}}}`)
	if routes := existingServeRoutes(raw, "http://127.0.0.1:47821"); len(routes) != 0 {
		t.Fatal("public Funnel should not be advertised as private Tailscale")
	}
}
