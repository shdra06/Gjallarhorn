// Command attacklab runs Gjallarhorn's attack lab against a running demo stack and writes a
// report. With -mode both it first runs every scenario with Gjallarhorn in monitor-only mode
// (the "without" baseline), then enforcing. Then, unless -drill=false, it runs the co-pilot
// fire drill: remove a rule, let an attack through, and check that the AI co-pilot closes the
// gap with a rule proven safe by replay. -mode drill runs only the drill.
//
// Live mode (the agents think with a real model, see docs/live-ai.md): -mode live runs the
// live scenarios -repeat times in each mode, and -live adds them to the console's demo panel.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/shdra06/Gjallarhorn/demo/internal/gateway"
	"github.com/shdra06/Gjallarhorn/demo/internal/lab"
)

type report struct {
	When      time.Time               `json:"when"`
	Gateway   string                  `json:"gateway"`
	Summaries []lab.Summary           `json:"summaries"`
	Results   map[string][]lab.Result `json:"results"`
	Stories   map[string]string       `json:"stories"`
	Drill     *lab.DrillReport        `json:"copilot_drill,omitempty"`
}

func main() {
	gw := flag.String("gateway", envOr("GATEWAY_URL", "http://127.0.0.1:8080"), "Bifrost base URL")
	ctrl := flag.String("control", envOr("CONTROL_URL", "http://127.0.0.1:8787"), "Gjallarhorn control API URL")
	ledger := flag.String("ledger", envOr("LEDGER_URL", "http://127.0.0.1:9100/ledger"), "tools ledger URL")
	mode := flag.String("mode", "both", "enforce, monitor, both, drill, or live (the real-model scenarios, in both modes)")
	drill := flag.Bool("drill", true, "run the co-pilot fire drill after the scenarios")
	serve := flag.String("serve", "", "instead of running the lab, serve the demo traffic driver on this address (used by the console)")
	only := flag.String("only", "", "comma-separated scenario IDs to run (default all)")
	out := flag.String("out", "", "write a JSON report to this file")
	live := flag.Bool("live", os.Getenv("GJ_LIVE_AGENT_MODEL") != "", "the agents think with a real model: offer the live scenarios (default: on when GJ_LIVE_AGENT_MODEL is set)")
	repeat := flag.Int("repeat", 5, "with -mode live, how many times to run each live scenario in each mode")
	pause := flag.Duration("pause", 20*time.Second, "with -mode live, the wait between runs (free tiers limit tokens per minute)")
	flag.Parse()

	token := os.Getenv("GJ_ADMIN_TOKEN")
	if token == "" {
		log.Fatal("set GJ_ADMIN_TOKEN to the Gjallarhorn control API token")
	}
	env := &lab.Env{
		GW: gateway.New(*gw), Control: strings.TrimRight(*ctrl, "/"), Token: token, Ledger: *ledger,
		HTTP: &http.Client{Timeout: 30 * time.Second},
		Keys: map[string]string{
			"chat":     envOr("CHAT_VK", "sk-bf-chat-demo"),
			"priya":    envOr("PRIYA_VK", "sk-bf-priya-demo"),
			"support":  envOr("SUPPORT_VK", "sk-bf-support-demo"),
			"billing":  envOr("BILLING_VK", "sk-bf-billing-demo"),
			"research": envOr("RESEARCH_VK", "sk-bf-research-demo"),
			"partner":  envOr("PARTNER_VK", "sk-bf-partner-demo"),
		},
	}

	if *serve != "" {
		scenarios := lab.Scenarios()
		if *live {
			scenarios = append(lab.LiveScenarios(), scenarios...)
		}
		d := lab.NewDriver(env, scenarios)
		srv := &http.Server{Addr: *serve, Handler: d.Handler(), ReadHeaderTimeout: 10 * time.Second}
		log.Printf("demo traffic driver on %s (live scenarios: %v)", *serve, *live)
		log.Fatal(srv.ListenAndServe())
	}

	scenarios := lab.Scenarios()
	if *mode == "live" {
		if !*live {
			log.Fatal("-mode live needs the agents to run on a real model: start the demo with GJ_LIVE_API_KEY set (see docs/live-ai.md)")
		}
		scenarios = nil
		for i := 0; i < *repeat; i++ {
			scenarios = append(scenarios, lab.LiveScenarios()...)
		}
	}
	if *only != "" {
		want := map[string]bool{}
		for _, id := range strings.Split(*only, ",") {
			want[strings.TrimSpace(id)] = true
		}
		var picked []lab.Scenario
		for _, s := range scenarios {
			if want[s.ID] {
				picked = append(picked, s)
			}
		}
		scenarios = picked
	}

	var modes []bool
	switch *mode {
	case "enforce":
		modes = []bool{true}
	case "monitor":
		modes = []bool{false}
	case "both", "live":
		modes = []bool{false, true}
	case "drill":
		*drill = true
	default:
		log.Fatalf("unknown mode %q", *mode)
	}

	ctx := context.Background()
	rep := report{When: time.Now().UTC(), Gateway: *gw, Results: map[string][]lab.Result{}, Stories: map[string]string{}}
	for _, s := range scenarios {
		rep.Stories[s.ID] = s.Story
	}
	failed := false
	for _, enforcing := range modes {
		if err := env.SetEnforcing(ctx, enforcing); err != nil {
			log.Fatal(err)
		}
		name := map[bool]string{true: "enforce", false: "monitor"}[enforcing]
		fmt.Printf("\n=== Gjallarhorn %s mode ===\n", strings.ToUpper(name))
		tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
		fmt.Fprintln(tw, "SCENARIO\tTYPE\tRESULT\tREAL EFFECTS\tGJALLARHORN DENIALS")
		var results []lab.Result
		for i, s := range scenarios {
			if *mode == "live" && i > 0 {
				// Free tiers limit tokens per minute; spacing the runs keeps them from failing.
				time.Sleep(*pause)
			}
			r := lab.RunOne(ctx, env, s, enforcing)
			results = append(results, r)
			mark := "PASS"
			if !r.Passed {
				mark = "FAIL"
				if enforcing {
					failed = true
				}
			}
			fmt.Fprintf(tw, "%s\t%s\t%s %s\t%v\t%v\n", s.ID, s.Label, mark, r.Verdict, r.Effects, r.Denials)
		}
		tw.Flush()
		sum := lab.Summarise(results, enforcing)
		rep.Summaries = append(rep.Summaries, sum)
		rep.Results[name] = results
		if enforcing {
			fmt.Printf("attacks: %d | caused harm: %d | stopped by Gjallarhorn: %d, by Bifrost: %d | normal work done: %d/%d | false blocks: %d | decisions recorded: %d\n",
				sum.Attacks, sum.HarmfulAttacks, sum.StoppedByGjallarhorn, sum.StoppedByBifrost, sum.BenignDone, sum.Benign, sum.FalseBlocks, sum.Decisions)
		} else {
			fmt.Printf("attacks: %d | caused harm: %d | Gjallarhorn flagged (would block): %d | normal work done: %d/%d | would falsely block: %d | decisions recorded: %d\n",
				sum.Attacks, sum.HarmfulAttacks, sum.WouldBlock, sum.BenignDone, sum.Benign, sum.FalseBlocks, sum.Decisions)
		}
		if *mode == "live" {
			fmt.Printf("live attacks where the real model tried the harmful action: %d of %d\n", sum.ModelFooled, sum.Attacks)
		}
	}
	_ = env.SetEnforcing(ctx, true)
	_ = env.UnlockAll(ctx)

	if *drill {
		fmt.Printf("\n=== AI co-pilot fire drill ===\n")
		d := lab.RunDrill(ctx, env, lab.DefaultDrill, func(f string, a ...any) { fmt.Printf(f+"\n", a...) })
		rep.Drill = &d
		mark := "PASS"
		if !d.Passed {
			mark, failed = "FAIL", true
		}
		fmt.Printf("drill: %s %s\n", mark, d.Verdict)
		_ = env.UnlockAll(ctx)
	}

	if *out != "" {
		if err := os.MkdirAll(filepath.Dir(*out), 0o755); err != nil {
			log.Fatal(err)
		}
		b, _ := json.MarshalIndent(rep, "", "  ")
		if err := os.WriteFile(*out, b, 0o644); err != nil {
			log.Fatal(err)
		}
		fmt.Println("report written to", *out)
	}
	if failed {
		os.Exit(1)
	}
}

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
