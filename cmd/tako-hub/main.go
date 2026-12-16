package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/hub"
	"github.com/cianpixel/tako/internal/releaseinstall"
)

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "update" {
		if len(os.Args) != 2 {
			fmt.Fprintln(os.Stderr, "Usage: takohub update")
			os.Exit(1)
		}
		executable, err := os.Executable()
		if err == nil {
			err = releaseinstall.HubPath(executable)
		}
		if err == nil {
			err = releaseinstall.Run("hub")
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "service" {
		if err := hubService(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	flag.Usage = func() {
		fmt.Fprintln(flag.CommandLine.Output(), "Usage: takohub [flags]")
		fmt.Fprintln(flag.CommandLine.Output(), "       takohub update")
		fmt.Fprintln(flag.CommandLine.Output(), "       takohub service <install|start|stop|status|restart|uninstall>")
		fmt.Fprintln(flag.CommandLine.Output(), "\nFlags:")
		flag.PrintDefaults()
	}
	version := flag.Bool("version", false, "Print the Hub version")
	initAdmin := flag.Bool("init-admin", false, "Initialize the Hub administrator and exit")
	defaultDB := filepath.Join(".", "tako-hub-data", "hub.sqlite")
	listenAddr := flag.String("listen", envOr("TAKO_HUB_LISTEN", "0.0.0.0:8088"), "HTTP listen address")
	dbPath := flag.String("db", envOr("TAKO_HUB_DB", defaultDB), "SQLite database path")
	tlsCert := flag.String("tls-cert", envOr("TAKO_HUB_TLS_CERT", ""), "Optional TLS certificate path")
	tlsKey := flag.String("tls-key", envOr("TAKO_HUB_TLS_KEY", ""), "Optional TLS private key path")
	flag.Parse()
	if *version {
		fmt.Println(config.AppVersion)
		return
	}

	store, err := hub.OpenStore(*dbPath)
	if err != nil {
		log.Fatalf("failed to open hub database: %v", err)
	}
	defer store.Close()

	adminUser, genPass, created, err := store.BootstrapDefaultAdmin(
		os.Getenv("TAKO_HUB_ADMIN_USER"),
		os.Getenv("TAKO_HUB_ADMIN_PASSWORD"),
	)
	if err != nil {
		log.Fatalf("failed to bootstrap hub admin: %v", err)
	}
	if created {
		fmt.Println("================================================================")
		fmt.Println("  TAKO HUB INITIALIZED (Public Sign-up Locked)")
		fmt.Printf("  Admin Username : %s\n", adminUser)
		if genPass != "" {
			fmt.Printf("  Admin Password : %s\n", genPass)
			fmt.Println("  (Save this password now or change it after signing in!)")
		} else {
			fmt.Println("  Admin Password : (set from TAKO_HUB_ADMIN_PASSWORD)")
		}
		fmt.Println("================================================================")
	}
	if *initAdmin {
		if !created {
			fmt.Println("Hub administrator already exists; its password was not changed.")
		}
		return
	}

	var allowedGH []string
	if raw := strings.TrimSpace(os.Getenv("GITHUB_ALLOWED_USERS")); raw != "" {
		for _, item := range strings.Split(raw, ",") {
			if trimmed := strings.TrimSpace(item); trimmed != "" {
				allowedGH = append(allowedGH, trimmed)
			}
		}
	}

	var httpSrv *http.Server
	srv := hub.NewServer(store, hub.Config{
		GitHubClientID:     strings.TrimSpace(os.Getenv("GITHUB_CLIENT_ID")),
		GitHubClientSecret: strings.TrimSpace(os.Getenv("GITHUB_CLIENT_SECRET")),
		GitHubAllowedUsers: allowedGH,
		CORSOrigin:         strings.TrimSpace(os.Getenv("TAKO_HUB_CORS_ORIGIN")),
		RestartForUpdate: func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = httpSrv.Shutdown(ctx)
			_ = store.Close()
			os.Exit(1) // systemd's Restart=on-failure starts the verified replacement.
		},
	})

	httpSrv = &http.Server{
		Addr:              *listenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		fmt.Println("\nShutting down Tako Hub...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
	}()

	log.Printf("Tako Hub listening on %s (db: %s)", *listenAddr, *dbPath)
	if *tlsCert != "" && *tlsKey != "" {
		if err := httpSrv.ListenAndServeTLS(*tlsCert, *tlsKey); err != nil && err != http.ErrServerClosed {
			log.Fatalf("hub server error: %v", err)
		}
	} else {
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("hub server error: %v", err)
		}
	}
}
