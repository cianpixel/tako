package api

import (
	"encoding/json"
	"net/http"

	"github.com/tako-dev/tako/internal/p2p"
)

func (s *Server) handleHubStatus(w http.ResponseWriter, r *http.Request) {
	if s.P2P == nil {
		writeJSON(w, http.StatusOK, p2p.HubStatusSnapshot{CustomICEServers: []p2p.ICEServerEntry{}})
		return
	}
	writeJSON(w, http.StatusOK, s.P2P.Status())
}

func (s *Server) handleHubConnect(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalDesktop(w, r) {
		return
	}
	if s.P2P == nil {
		writeErr(w, http.StatusNotImplemented, "P2P_DISABLED", "P2P manager is not initialized")
		return
	}
	var body struct {
		HubURL string `json:"hub_url"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	userCode, verifyURL, exp, err := s.P2P.StartDeviceLink(r.Context(), body.HubURL)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "HUB_CONNECT_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user_code":   userCode,
		"verify_url":  verifyURL,
		"expires_at":  exp,
	})
}

func (s *Server) handleHubDisconnect(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalDesktop(w, r) {
		return
	}
	if s.P2P != nil {
		s.P2P.DisconnectHub()
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleHubUpdateICE(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalDesktop(w, r) {
		return
	}
	if s.P2P == nil {
		writeErr(w, http.StatusNotImplemented, "P2P_DISABLED", "P2P manager is not initialized")
		return
	}
	var body struct {
		CustomICEServers []p2p.ICEServerEntry `json:"custom_ice_servers"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	s.P2P.UpdateCustomICEServers(body.CustomICEServers)
	writeJSON(w, http.StatusOK, s.P2P.Status())
}

func (s *Server) handleHubCreateQRInvite(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalDesktop(w, r) {
		return
	}
	if s.P2P == nil {
		writeErr(w, http.StatusNotImplemented, "P2P_DISABLED", "P2P manager is not initialized")
		return
	}
	res, err := s.P2P.CreateQRInvite(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadRequest, "QR_INVITE_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleHubListDevices(w http.ResponseWriter, r *http.Request) {
	if s.P2P == nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []any{}})
		return
	}
	raw, err := s.P2P.ListHubPairedDevices(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, "HUB_DEVICES_FAILED", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (s *Server) handleHubRevokeDevice(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalDesktop(w, r) {
		return
	}
	if s.P2P == nil {
		writeErr(w, http.StatusNotImplemented, "P2P_DISABLED", "P2P manager is not initialized")
		return
	}
	id := r.PathValue("id")
	if err := s.P2P.RevokeHubPairedDevice(r.Context(), id); err != nil {
		writeErr(w, http.StatusBadRequest, "HUB_REVOKE_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"revoked": id})
}
