// Package relayconfig defines the Hub-owned policy shared by both relay endpoints.
package relayconfig

import "errors"

type Settings struct {
	Enabled       bool `json:"enabled"`
	P2PTimeoutMS  int  `json:"p2p_timeout_ms"`
	QueueLimitMiB int  `json:"queue_limit_mib"`
}

func Default() Settings {
	return Settings{Enabled: true, P2PTimeoutMS: 5000, QueueLimitMiB: 4}
}
func (s Settings) Validate() error {
	if s.P2PTimeoutMS < 1000 || s.P2PTimeoutMS > 30000 || s.QueueLimitMiB < 1 || s.QueueLimitMiB > 16 {
		return errors.New("relay settings outside supported limits")
	}
	return nil
}
