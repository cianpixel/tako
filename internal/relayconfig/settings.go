// Package relayconfig defines the Hub-owned policy shared by both relay endpoints.
package relayconfig

import "errors"

type Settings struct {
	Enabled       bool `json:"enabled"`
	P2PTimeoutMS  int  `json:"p2p_timeout_ms"`
	BatchMS       int  `json:"batch_ms"`
	QueueLimitMiB int  `json:"queue_limit_mib"`
	MaxInflight   int  `json:"max_inflight"`
}

func Default() Settings {
	return Settings{Enabled: true, P2PTimeoutMS: 5000, BatchMS: 20, QueueLimitMiB: 4, MaxInflight: 8}
}
func (s Settings) Validate() error {
	if s.P2PTimeoutMS < 1000 || s.P2PTimeoutMS > 30000 || s.BatchMS < 0 || s.BatchMS > 100 || s.QueueLimitMiB < 1 || s.QueueLimitMiB > 16 || s.MaxInflight < 1 || s.MaxInflight > 32 {
		return errors.New("relay settings outside supported limits")
	}
	return nil
}
