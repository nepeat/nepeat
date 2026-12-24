// imds answers the EC2 instance metadata API for whatever machine asks.
//
// The caller's identity comes from its MAC address, so one server can sit in
// front of several "instances". Every credential it returns is fake.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"
)

type config struct {
	Listen                 []string          `json:"listen"`
	AllowV1                bool              `json:"allowV1"`
	Oracle                 oracleConfig      `json:"oracle"`
	InstanceType           string            `json:"instanceType"`
	Region                 string            `json:"region"`
	AvailabilityZone       string            `json:"availabilityZone"`
	AccountID              string            `json:"accountId"`
	ImageID                string            `json:"imageId"`
	IAMRole                string            `json:"iamRole"`
	Tags                   map[string]string `json:"tags"`
	UserData               string            `json:"userData"`
	SpotTerminationCelsius float64           `json:"spotTerminationCelsius"`
}

type oracleConfig struct {
	Enable bool    `json:"enable"`
	Shape  string  `json:"shape"`
	OCPUs  float64 `json:"ocpus"`
	Memory float64 `json:"memoryInGBs"`
}

func main() {
	path := flag.String("config", "", "JSON configuration file")
	flag.Parse()
	raw, err := os.ReadFile(*path)
	if err != nil {
		log.Fatal(err)
	}
	var cfg config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		log.Fatalf("%s: %v", *path, err)
	}
	if len(cfg.Listen) == 0 {
		log.Fatal("no listen addresses configured")
	}

	card := &card{fs: os.DirFS("/"), cores: runtime.NumCPU()}
	srv := &http.Server{
		Handler:           newHandler(cfg, card, lookupCaller),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       time.Minute,
		MaxHeaderBytes:    16 << 10,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	failed := make(chan error, len(cfg.Listen))
	lc := net.ListenConfig{Control: freebind}
	for _, addr := range cfg.Listen {
		l, err := lc.Listen(ctx, "tcp", addr)
		if err != nil {
			log.Fatal(err)
		}
		log.Printf("listening on %s", l.Addr())
		go func() { failed <- srv.Serve(l) }()
	}

	select {
	case err := <-failed:
		log.Fatal(err)
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	srv.Shutdown(shutdown)
}

func newHandler(cfg config, c *card, lookup func(remote string) caller) http.Handler {
	aws := newAWS(cfg, c, lookup)
	oracle := &oracle{cfg: cfg.Oracle, card: c}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cfg.Oracle.Enable && isOraclePath(r.URL.Path) {
			oracle.ServeHTTP(w, r)
			return
		}
		aws.ServeHTTP(w, r)
	})
}
