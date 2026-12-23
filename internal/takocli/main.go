package takocli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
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
	"github.com/cianpixel/tako/internal/daemon"
	"github.com/cianpixel/tako/internal/daemonrun"
	"github.com/cianpixel/tako/internal/releaseinstall"
	"github.com/cianpixel/tako/internal/tui"
)

func Run() {
	if len(os.Args) < 2 {
		if graphicalSession() && startDesktop() {
			return
		}
		cmdUI(nil)
		return
	}

	switch os.Args[1] {
	case "--internal-restart":
		if len(os.Args) != 3 {
			fmt.Fprintln(os.Stderr, "invalid restart helper arguments")
			os.Exit(1)
		}
		if err := runRestartHelper(os.Args[2]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "uninstall-hooks", "--uninstall-remove-agent-hooks":
		_ = daemonrun.RunUninstallHooks()
	case "hook", "--hook":
		_ = daemonrun.RunHook()
	case "notify-click":
		_ = daemonrun.RunNotifyClick(os.Args[2:])
	case "daemon":
		cmdDaemon(os.Args[2:])
	case "serve":
		if len(os.Args) > 2 && os.Args[2] == "service" {
			if err := runServeService(os.Args[3:]); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
		} else {
			cmdStartDaemon(os.Args[2:], "tako serve")
		}
	case "ui", "web", "desktop", "app":
		cmdUI(os.Args[2:])
	case "--print-url":
		cmdUI([]string{"--print-url"})
	case "--daemon-child":
		if err := daemonrun.Run(daemonrun.Options{ListenAddr: "127.0.0.1:47821", Quiet: true}); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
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
	case "update":
		if len(os.Args) != 2 {
			fmt.Fprintln(os.Stderr, "Usage: tako update")
			os.Exit(1)
		}
		if runtime.GOOS == "windows" {
			if err := releaseinstall.UpdateWindows(); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		}
		restart, err := planUpdateRestart()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		executable, err := os.Executable()
		if err == nil {
			var kind string
			kind, err = releaseinstall.TakoKind(executable, os.Getenv("HOME"))
			if err == nil {
				err = releaseinstall.Run(kind)
				if err == nil && restart != nil {
					err = restart(executable)
				}
			}
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "tui":
		cmdTUI()
	case "version", "--version", "-v":
		fmt.Printf("tako %s (%s/%s)\n", config.AppVersion, runtime.GOOS, runtime.GOARCH)
	case "help", "--help", "-h":
		printUsage()
	default:
		printUsage()
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Println(`Tako — Terminal-first AI coding agent workspace

Usage:
  tako                             Open desktop if installed, otherwise the web workspace
  tako web                         Start the daemon if needed and open the web workspace
  tako --print-url                 Print a one-time web login URL
  tako update                      Update Tako on Linux or Windows
  tako serve [--addr 127.0.0.1:47821]  Run the server in the foreground
  tako serve service install       Install and start the user service
  tako serve service status        Show service status
  tako serve service uninstall     Stop and remove the user service
  tako daemon start [--addr <addr>] Run the daemon in the foreground
  tako daemon status [--json]
  tako daemon stop
  tako daemon restart              Restart the running daemon
  tako accounts list [--json]
  tako accounts add codex --name <name> [--device-auth]
  tako accounts import codex --home <path> [--name <name>]
  tako projects list [--json]
  tako projects add <path> [--name <name>]
  tako terminal list [--json]
  tako terminal new [--project <id>] [--account <id>] [--shell <sh>] [--command <cmd>]
  tako history list [--project <id>] [--json]
  tako history search <query> [--json]
  tako sessions resume <session-id> [--account <id>]
  tako remote pair                       Create a device pairing code
  tako remote devices                    List paired devices
  tako remote revoke <device-id>         Revoke a paired device
  tako remote hub link <https://hub-url>  Link this computer to Tako Hub
  tako remote hub status                 Show Hub connection status
  tako tui                               Open the terminal interface
  tako version                           Show the installed version
  tako help                              Show this help`)
}

func cmdDaemon(args []string) {
	if len(args) < 1 {
		fmt.Println("Usage: tako daemon <start|status|stop|restart>")
		os.Exit(1)
	}
	switch args[0] {
	case "start":
		cmdStartDaemon(args[1:], "tako daemon start")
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
	case "restart":
		restart, err := planUpdateRestart()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		if restart == nil {
			fmt.Println("Tako daemon is not running.")
			return
		}
		executable, err := os.Executable()
		if err == nil {
			err = restart(executable)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	default:
		fmt.Println("Usage: tako daemon <start|status|stop|restart>")
		os.Exit(1)
	}
}

func cmdStartDaemon(args []string, name string) {
	fs := flag.NewFlagSet(name, flag.ExitOnError)
	addr := fs.String("addr", "127.0.0.1:47821", "Listen address (loopback default)")
	trusted := fs.String("trusted-origin", "", "Comma-separated trusted remote origins/patterns (e.g. *.ts.net)")
	waitExisting := fs.Bool("wait-existing", false, "Wait for an existing daemon before starting (for service managers)")
	_ = fs.Parse(args)
	var origins []string
	for _, o := range strings.Split(*trusted, ",") {
		if t := strings.TrimSpace(o); t != "" {
			origins = append(origins, t)
		}
	}
	for {
		if *waitExisting {
			for daemonHealthy() {
				time.Sleep(time.Second)
			}
		}
		err := runDaemon(*addr, origins)
		if err == nil {
			return
		}
		if *waitExisting && errors.Is(err, daemon.ErrAlreadyRunning) {
			time.Sleep(time.Second)
			continue
		}
		fmt.Fprintf(os.Stderr, "daemon error: %v\n", err)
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
	if err := ensureDaemon(); err != nil {
		fmt.Fprintf(os.Stderr, "Could not start Tako daemon: %v\n", err)
		os.Exit(1)
	}
	info, body, err := apiCall("POST", "/api/v1/auth/bootstrap-code", nil)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Tako daemon is not running (%v). Run tako to start it.\n", err)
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
	if graphicalSession() && openBrowser(openURL) == nil {
		fmt.Printf("Opened Tako in your browser (http://%s).\n", info.Addr)
		return
	}
	fmt.Printf("Open this one-time login URL in your browser:\n%s\n", openURL)
	host, port, splitErr := net.SplitHostPort(info.Addr)
	if splitErr == nil && (host == "127.0.0.1" || host == "localhost" || host == "::1") {
		fmt.Printf("\nFor a remote server, run this on your computer and keep it open:\n  ssh -L %s:127.0.0.1:%s USER@SERVER\nThen open the URL above on your computer.\n", port, port)
	}
}

func graphicalSession() bool {
	if os.Getenv("SSH_CONNECTION") != "" || os.Getenv("SSH_TTY") != "" {
		return false
	}
	return runtime.GOOS != "linux" || os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != ""
}

func findDesktopBinary(executable string) string {
	dir := filepath.Dir(executable)
	candidates := []string{filepath.Join(dir, "tako-desktop")}
	if runtime.GOOS == "windows" {
		candidates = []string{filepath.Join(dir, "..", "tako.exe")}
	} else {
		candidates = append(candidates, filepath.Join(dir, "..", "lib", "tako", "tako-desktop"))
		if runtime.GOOS == "linux" {
			candidates = append(candidates, "/usr/lib/tako/tako-desktop")
		}
	}
	for _, candidate := range candidates {
		info, err := os.Stat(candidate)
		if err == nil && info.Mode().IsRegular() && (runtime.GOOS == "windows" || info.Mode()&0111 != 0) {
			return candidate
		}
	}
	return ""
}

func startDesktop() bool {
	executable, err := os.Executable()
	if err != nil {
		return false
	}
	desktop := findDesktopBinary(executable)
	if desktop == "" {
		return false
	}
	if err := exec.Command(desktop).Start(); err != nil {
		return false
	}
	fmt.Println("Opened Tako Desktop.")
	return true
}

func openBrowser(u string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.CommandContext(ctx, "rundll32", "url.dll,FileProtocolHandler", u)
	case "darwin":
		cmd = exec.CommandContext(ctx, "open", u)
	default:
		cmd = exec.CommandContext(ctx, "xdg-open", u)
	}
	return cmd.Run()
}

func ensureDaemon() error {
	if _, _, err := apiCall("GET", "/api/v1/health", nil); err == nil {
		return nil
	}
	paths, err := config.DefaultPaths()
	if err != nil {
		return err
	}
	logPath := filepath.Join(paths.DataDir, "cli-daemon.log")
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	executable, err := os.Executable()
	if err != nil {
		_ = logFile.Close()
		return err
	}
	cmd := exec.Command(executable, "--daemon-child")
	configureDetachedDaemon(cmd)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	err = cmd.Start()
	_ = logFile.Close()
	if err != nil {
		return err
	}
	// Another CLI may be starting the same daemon. The instance lock ensures
	// only one survives; wait for the shared health endpoint in either case.
	go func() { _ = cmd.Wait() }()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		if _, _, err := apiCall("GET", "/api/v1/health", nil); err == nil {
			return nil
		}
		time.Sleep(150 * time.Millisecond)
	}
	return fmt.Errorf("daemon did not become ready; check %s", logPath)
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
		fmt.Println("Usage: tako remote <pair|devices|revoke|hub>")
		os.Exit(1)
	}
	switch args[0] {
	case "hub":
		if len(args) < 2 || (args[1] != "link" && args[1] != "status") {
			fmt.Fprintln(os.Stderr, "Usage: tako remote hub link <https://hub-url> | tako remote hub status")
			os.Exit(1)
		}
		if args[1] == "status" {
			_, body, err := apiCall("GET", "/api/v1/remote/hub/status", nil)
			mustPrint(body, err)
			return
		}
		if len(args) != 3 {
			fmt.Fprintln(os.Stderr, "Usage: tako remote hub link <https://hub-url>")
			os.Exit(1)
		}
		if err := ensureDaemon(); err != nil {
			fmt.Fprintf(os.Stderr, "Could not start Tako daemon: %v\n", err)
			os.Exit(1)
		}
		_, body, err := apiCall("POST", "/api/v1/remote/hub/connect", map[string]string{"hub_url": args[2]})
		if err != nil {
			mustPrint(nil, err)
			return
		}
		var link struct {
			UserCode  string `json:"user_code"`
			VerifyURL string `json:"verify_url"`
		}
		if json.Unmarshal(body, &link) != nil || link.UserCode == "" || link.VerifyURL == "" {
			fmt.Fprintln(os.Stderr, "Invalid response from Tako daemon")
			os.Exit(1)
		}
		fmt.Printf("Open this URL on any device and approve this computer:\n%s\n\nCode: %s\n", link.VerifyURL, link.UserCode)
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
