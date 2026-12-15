package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/auth"
	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/daemonrun"
	"github.com/cianpixel/tako/internal/tui"
)

func main() {
	if len(os.Args) < 2 {
		cmdUI(nil)
		return
	}

	switch os.Args[1] {
	case "uninstall-hooks", "--uninstall-remove-agent-hooks":
		_ = daemonrun.RunUninstallHooks()
	case "hook", "--hook":
		_ = daemonrun.RunHook()
	case "notify-click":
		_ = daemonrun.RunNotifyClick(os.Args[2:])
	case "daemon":
		cmdDaemon(os.Args[2:])
	case "ui", "desktop", "app":
		cmdUI(os.Args[2:])
	case "accounts":
		cmdAccounts(os.Args[2:])
	case "projects":
		cmdProjects(os.Args[2:])
	case "terminal":
		cmdTerminal(os.Args[2:])
	case "history":
		cmdHistory(os.Args[2:])
	case "sessions":
		cmdSessions(os.Args[2:])
	case "remote":
		cmdRemote(os.Args[2:])
	case "tui":
		cmdTUI()
	case "version", "--version", "-v":
		fmt.Printf("tako %s (%s/%s)\n", config.AppVersion, runtime.GOOS, runtime.GOARCH)
	default:
		printUsage()
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Println(`Tako — Terminal-first AI coding agent workspace

Usage:
  tako daemon start [--addr 127.0.0.1:47821] [--trusted-origin "*.ts.net"]
  tako daemon status [--json]
  tako daemon stop
  tako ui [--print-url]            Open the Web UI or print its one-time URL
  tako accounts list [--json]
  tako accounts add codex --name <name> [--device-auth]
  tako accounts import codex --home <path> [--name <name>]
  tako projects list [--json]
  tako projects add <path> [--name <name>]
  tako terminal list [--json]
  tako terminal new [--project <id>] [--account <id>] [--shell <sh>] [--command <cmd>]
  tako history list [--project <id>] [--json]
  tako history search <query> [--json]
  tako sessions resume <session-id> [--account <id>]`)
}

func cmdDaemon(args []string) {
	if len(args) < 1 {
		fmt.Println("Usage: tako daemon <start|status|stop>")
		os.Exit(1)
	}
	switch args[0] {
	case "start":
		fs := flag.NewFlagSet("daemon start", flag.ExitOnError)
		addr := fs.String("addr", "127.0.0.1:47821", "Listen address (loopback default)")
		trusted := fs.String("trusted-origin", "", "Comma-separated trusted remote origins/patterns (e.g. *.ts.net)")
		_ = fs.Parse(args[1:])
		var origins []string
		for _, o := range strings.Split(*trusted, ",") {
			if t := strings.TrimSpace(o); t != "" {
				origins = append(origins, t)
			}
		}
		if err := runDaemon(*addr, origins); err != nil {
			fmt.Fprintf(os.Stderr, "daemon error: %v\n", err)
			os.Exit(1)
		}
	case "status":
		info, body, err := apiCall("GET", "/api/v1/health", nil)
		if err != nil {
			fmt.Fprintf(os.Stderr, "daemon not running: %v\n", err)
			os.Exit(1)
		}
		if hasFlag(args, "--json") {
			fmt.Println(string(body))
			return
		}
		fmt.Printf("Tako daemon running (PID=%d, addr=http://%s, version=%s)\n%s\n", info.PID, info.Addr, info.Version, string(body))
	case "stop":
		_, body, err := apiCall("POST", "/api/v1/daemon/stop", nil)
		if err != nil {
			fmt.Fprintf(os.Stderr, "failed to stop daemon: %v\n", err)
			os.Exit(1)
		}
		fmt.Println(string(body))
	default:
		fmt.Println("Usage: tako daemon <start|status|stop>")
		os.Exit(1)
	}
}

func runDaemon(listenAddr string, trustedOrigins []string) error {
	return daemonrun.Run(daemonrun.Options{
		ListenAddr:     listenAddr,
		TrustedOrigins: trustedOrigins,
		Quiet:          false,
	})
}

func cmdUI(args []string) {
	useBrowser := hasFlag(args, "--browser") || hasFlag(args, "--web") || hasFlag(args, "--print-url")
	if !useBrowser {
		if desktopBin := findDesktopBinary(); desktopBin != "" {
			cmd := exec.Command(desktopBin)
			if err := cmd.Start(); err == nil {
				fmt.Printf("Opened native Tako Desktop window (%s)\n", desktopBin)
				return
			}
		}
	}

	info, body, err := apiCall("POST", "/api/v1/auth/bootstrap-code", nil)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Tako daemon is not running (%v). Start it with: tako daemon start\n", err)
		os.Exit(1)
	}
	var resp struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(body, &resp); err != nil || resp.Code == "" {
		fmt.Fprintf(os.Stderr, "Failed to obtain bootstrap code\n")
		os.Exit(1)
	}
	openURL := fmt.Sprintf("http://%s/auth/bootstrap?code=%s", info.Addr, resp.Code)
	if hasFlag(args, "--print-url") {
		fmt.Println(openURL)
		return
	}
	fmt.Printf("Opening Tako UI: http://%s\n", info.Addr)
	openBrowser(openURL)
}

func findDesktopBinary() string {
	exePath, _ := os.Executable()
	dir := filepath.Dir(exePath)
	candidates := []string{
		filepath.Join(dir, "tako-desktop.exe"),
		"tako-desktop.exe",
	}
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}
	if p, err := exec.LookPath("tako-desktop.exe"); err == nil {
		return p
	}
	return ""
}

func openBrowser(u string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	case "darwin":
		cmd = exec.Command("open", u)
	default:
		cmd = exec.Command("xdg-open", u)
	}
	_ = cmd.Start()
}

func cmdAccounts(args []string) {
	if len(args) < 1 {
		fmt.Println("Usage: tako accounts <list|add|import>")
		os.Exit(1)
	}
	switch args[0] {
	case "list":
		_, body, err := apiCall("GET", "/api/v1/accounts", nil)
		mustPrint(body, err)
	case "add":
		fs := flag.NewFlagSet("accounts add", flag.ExitOnError)
		name := fs.String("name", "Codex Account", "Display name")
		deviceAuth := fs.Bool("device-auth", false, "Use --device-auth")
		_ = fs.Parse(skipProviderArg(args[1:]))
		_, body, err := apiCall("POST", "/api/v1/accounts/codex", map[string]any{"display_name": *name, "device_auth": *deviceAuth})
		mustPrint(body, err)
	case "import":
		fs := flag.NewFlagSet("accounts import", flag.ExitOnError)
		home := fs.String("home", "", "Path to existing CODEX_HOME")
		name := fs.String("name", "", "Display name")
		_ = fs.Parse(skipProviderArg(args[1:]))
		_, body, err := apiCall("POST", "/api/v1/accounts/codex/import", map[string]any{"display_name": *name, "home_path": *home})
		mustPrint(body, err)
	}
}

func cmdProjects(args []string) {
	if len(args) < 1 {
		fmt.Println("Usage: tako projects <list|add>")
		os.Exit(1)
	}
	switch args[0] {
	case "list":
		_, body, err := apiCall("GET", "/api/v1/projects", nil)
		mustPrint(body, err)
	case "add":
		if len(args) < 2 {
			fmt.Println("Usage: tako projects add <path> [--name <name>]")
			os.Exit(1)
		}
		p := args[1]
		fs := flag.NewFlagSet("projects add", flag.ExitOnError)
		name := fs.String("name", "", "Project name")
		_ = fs.Parse(args[2:])
		_, body, err := apiCall("POST", "/api/v1/projects", map[string]any{"path": p, "name": *name})
		mustPrint(body, err)
	}
}

func cmdTerminal(args []string) {
	if len(args) < 1 {
		fmt.Println("Usage: tako terminal <list|new>")
		os.Exit(1)
	}
	switch args[0] {
	case "list":
		_, body, err := apiCall("GET", "/api/v1/terminals", nil)
		mustPrint(body, err)
	case "new":
		fs := flag.NewFlagSet("terminal new", flag.ExitOnError)
		proj := fs.String("project", "", "Project ID")
		acc := fs.String("account", "", "Account ID")
		shell := fs.String("shell", "", "Shell")
		cmd := fs.String("command", "", "Command (e.g. codex)")
		_ = fs.Parse(args[1:])
		payload := map[string]any{"shell": *shell, "command": *cmd}
		if *proj != "" {
			payload["project_id"] = *proj
		}
		if *acc != "" {
			payload["account_id"] = *acc
		}
		_, body, err := apiCall("POST", "/api/v1/terminals", payload)
		mustPrint(body, err)
	}
}

func cmdHistory(args []string) {
	if len(args) < 1 {
		fmt.Println("Usage: tako history <list|search>")
		os.Exit(1)
	}
	switch args[0] {
	case "list":
		fs := flag.NewFlagSet("history list", flag.ExitOnError)
		proj := fs.String("project", "", "Project ID")
		_ = fs.Bool("json", false, "Output JSON")
		_ = fs.Parse(args[1:])
		_, body, err := apiCall("GET", "/api/v1/sessions?project_id="+url.QueryEscape(*proj), nil)
		mustPrint(body, err)
	case "search":
		if len(args) < 2 {
			fmt.Println("Usage: tako history search <query>")
			os.Exit(1)
		}
		_, body, err := apiCall("GET", "/api/v1/sessions?q="+url.QueryEscape(args[1]), nil)
		mustPrint(body, err)
	}
}

func cmdSessions(args []string) {
	if len(args) < 2 || args[0] != "resume" {
		fmt.Println("Usage: tako sessions resume <session-id> [--account <id>]")
		os.Exit(1)
	}
	sid := args[1]
	fs := flag.NewFlagSet("sessions resume", flag.ExitOnError)
	acc := fs.String("account", "", "Account ID")
	_ = fs.Parse(args[2:])
	_, body, err := apiCall("POST", "/api/v1/sessions/"+sid+"/resume", map[string]any{"account_id": *acc})
	mustPrint(body, err)
}

func cmdRemote(args []string) {
	if len(args) < 1 {
		fmt.Println("Usage: tako remote <pair|devices|revoke>")
		os.Exit(1)
	}
	switch args[0] {
	case "pair":
		_, body, err := apiCall("POST", "/api/v1/remote/pair/start", nil)
		mustPrint(body, err)
	case "devices":
		_, body, err := apiCall("GET", "/api/v1/remote/devices", nil)
		mustPrint(body, err)
	case "revoke":
		if len(args) < 2 {
			fmt.Println("Usage: tako remote revoke <device-id>")
			os.Exit(1)
		}
		_, body, err := apiCall("DELETE", "/api/v1/remote/devices/"+args[1], nil)
		mustPrint(body, err)
	}
}

func cmdTUI() {
	paths, err := config.DefaultPaths()
	if err != nil {
		fmt.Fprintf(os.Stderr, "config error: %v\n", err)
		os.Exit(1)
	}
	info, err := auth.ReadDaemonInfo(paths.DaemonInfoPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Tako daemon is not running (%v). Start it with: tako daemon start\n", err)
		os.Exit(1)
	}
	if err := tui.Run(info); err != nil {
		fmt.Fprintf(os.Stderr, "tui error: %v\n", err)
		os.Exit(1)
	}
}

func skipProviderArg(args []string) []string {
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		return args[1:]
	}
	return args
}

func hasFlag(args []string, f string) bool {
	for _, a := range args {
		if a == f {
			return true
		}
	}
	return false
}

func apiCall(method, path string, payload any) (*auth.DaemonInfo, []byte, error) {
	paths, err := config.DefaultPaths()
	if err != nil {
		return nil, nil, err
	}
	info, err := auth.ReadDaemonInfo(paths.DaemonInfoPath)
	if err != nil {
		return nil, nil, fmt.Errorf("cannot read %s: %w", paths.DaemonInfoPath, err)
	}
	if info.Version != "" && info.Version != config.AppVersion {
		fmt.Fprintf(os.Stderr, "Warning: CLI version (%s) differs from running daemon (%s)\n", config.AppVersion, info.Version)
	}
	var reqBody io.Reader
	if payload != nil {
		b, _ := json.Marshal(payload)
		reqBody = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, "http://"+info.Addr+path, reqBody)
	if err != nil {
		return info, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return info, nil, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 400 {
		return info, b, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return info, b, nil
}

func mustPrint(body []byte, err error) {
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(string(body))
}
