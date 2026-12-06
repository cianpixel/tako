//go:build windows && !bundled_conpty

package conptyruntime

// Untagged Go builds use Windows' own ConPTY. No redistributable bytes are embedded,
// and no cached runtime is extracted or loaded even if one was used previously.
const Bundled = false

func DLLPath() (string, error) { return "", nil }

// Inbox ConPTY has no redistributable reference-release API. The terminal
// adapter shuts down its console after process exit, keeping the output pipe
// open until the reader has drained it to EOF.
func Release(handle uintptr) error { return nil }
