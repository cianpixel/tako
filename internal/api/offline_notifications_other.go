//go:build !windows

package api

import "context"

func (s *Server) StartOfflineAgentNotifications(context.Context) {}
