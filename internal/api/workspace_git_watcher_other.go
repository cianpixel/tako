//go:build !windows

package api

type gitWatchManager struct{}

func newGitWatchManager(_ *EventBus) *gitWatchManager               { return &gitWatchManager{} }
func (m *gitWatchManager) Close()                                   {}
func (m *gitWatchManager) EnsureWatching(_ string, _ *gitStatusResponse)     {}
func (m *gitWatchManager) NotifyLocalMutation(_ string, _ gitStatusResponse) {}
