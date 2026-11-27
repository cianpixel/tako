//go:build !windows

package api

import "net/http"

func (s *Server) handleNativeNotification(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "unsupported"})
}

func (s *Server) handleNativeNotificationClicked(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "unsupported"})
}
