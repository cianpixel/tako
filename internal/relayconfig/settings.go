// Package relayconfig defines the Hub-owned policy shared by both relay endpoints.
package relayconfig

import "errors"

type Settings struct {
	Enabled       bool `json:"enabled"`
	QueueLimitMiB int  `json:"queue_limit_mib"`
}

func Default() Settings {
	return Settings{Enabled: true, QueueLimitMiB: 4}
}
func (s Settings) Validate() error {
	if s.QueueLimitMiB < 1 || s.QueueLimitMiB > 16 {
		return errors.New("relay settings outside supported limits")
	}
	return nil
}
