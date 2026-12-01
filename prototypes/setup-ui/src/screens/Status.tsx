import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { ago, clock, dateLabel, setState, state, T0, toast } from "../data";
import { Button, Icon } from "../ui";

// ---- Fake live server metrics ---------------------------------------------

const BUDGET = 80;
const POINTS = 31; // one sample per minute, last 30 minutes

function seedMemory() {
  const out: number[] = [];
  for (let i = 0; i < POINTS; i++) {
    const minsAgo = POINTS - 1 - i;
    let v = 37.5 + Math.sin(i / 3) * 0.9 + (i % 4) * 0.3;
    if (minsAgo <= 8 && minsAgo >= 3) v += 9 - Math.abs(minsAgo - 5) * 1.6; // agent burst
    out.push(Math.round(v * 10) / 10);
  }
  return out;
}

export const [memory, setMemory] = createSignal(seedMemory());
export const [stopped, setStopped] = createSignal(false);
export const currentMb = () => memory()[memory().length - 1];

setInterval(() => {
  if (stopped()) return;
  setMemory((m) => {
    const last = m[m.length - 1];
    const next = Math.round((last + (Math.random() - 0.5) * 0.8) * 10) / 10;
    return [...m.slice(0, -1), Math.min(46, Math.max(36, next))];
  });
}, 2000);

// ---- Screen ---------------------------------------------------------------

export function Status() {
  return (
    <div class="page">
      <header class="page-head">
        <div>
          <h1>Status</h1>
          <p class="lede">What the background server is doing, and what agents asked it to do.</p>
        </div>
      </header>

      <div class="status-grid">
        <ServerPanel />
        <MemoryPanel />
      </div>
      <Operations />
      <SettingsPanel />
    </div>
  );
}

function ServerPanel() {
  const [, tick] = createSignal(0);
  onSettled(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  });
  const atlas = () => state.envs.find((e) => e.name === "work")?.connections[0];
  const closesIn = () => {
    const used = atlas()?.lastUsedAt;
    if (!used) return null;
    const left = state.settings.idlePoolMinutes - Math.round((Date.now() - used) / 60_000);
    return left > 0 ? left : null;
  };
  return (
    <section class="panel server-panel" aria-labelledby="server-title">
      <header class="panel-head">
        <h2 id="server-title">Server</h2>
        <span class="status status-ok">
          <span class="status-dot" />
          Running
        </span>
      </header>
      <dl class="facts">
        <div>
          <dt>Version</dt>
          <dd class="mono">0.0.0-dev.20261201.4</dd>
        </div>
        <div>
          <dt>Up for</dt>
          <dd>2 h 14 min</dd>
        </div>
        <div>
          <dt>Idle exit</dt>
          <dd>
            Stays up while this page is open, then {state.settings.idleExitMinutes} min after the
            last command
          </dd>
        </div>
      </dl>
      <h3 class="subhead">Connection pools</h3>
      <ul class="pools">
        <li>
          <span class="pool-dot pool-open" />
          <span class="mono">work / atlas-main</span>
          <span class="muted small">
            open · 3 sockets{closesIn() ? ` · closes in ${closesIn()} min if idle` : ""}
          </span>
        </li>
        <li>
          <span class="pool-dot" />
          <span class="mono">personal / local</span>
          <span class="muted small">closed</span>
        </li>
        <li>
          <span class="pool-dot" />
          <span class="mono">personal / cluster0</span>
          <span class="muted small">closed</span>
        </li>
      </ul>
    </section>
  );
}

function MemoryPanel() {
  const W = 420;
  const H = 120;
  const PAD = { l: 0, r: 0, t: 10, b: 18 };
  const max = 100;
  const x = (i: number) => PAD.l + (i / (POINTS - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b);
  const line = createMemo(() =>
    memory()
      .map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
      .join(" ")
  );
  const area = createMemo(() => `${line()} L${x(POINTS - 1)},${y(0)} L${x(0)},${y(0)} Z`);
  const [hover, setHover] = createSignal<number | null>(null);
  const peak = () => Math.max(...memory());

  const onMove = (e: PointerEvent) => {
    const svg = e.currentTarget as SVGSVGElement;
    const r = svg.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (POINTS - 1));
    setHover(Math.max(0, Math.min(POINTS - 1, i)));
  };

  return (
    <section class="panel memory-panel" aria-labelledby="mem-title">
      <header class="panel-head">
        <h2 id="mem-title">Memory</h2>
        <span class="muted small">last 30 min</span>
      </header>
      <div class="mem-hero">
        <span class="mem-value mono">{currentMb().toFixed(1)}</span>
        <span class="mem-unit">MB</span>
        <span class="mem-budget">
          of the {BUDGET} MB idle budget · peak {peak().toFixed(1)} MB
        </span>
      </div>
      <div class="spark-wrap">
        <svg
          class="spark"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Server memory over the last 30 minutes, now ${currentMb()} MB, budget ${BUDGET} MB`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          <line class="spark-base" x1="0" x2={W} y1={y(0)} y2={y(0)} />
          <line class="spark-budget" x1="0" x2={W} y1={y(BUDGET)} y2={y(BUDGET)} />
          <path class="spark-area" d={area()} />
          <path class="spark-line" d={line()} />
          <Show when={hover() !== null}>
            <line
              class="spark-cross"
              x1={x(hover() ?? 0)}
              x2={x(hover() ?? 0)}
              y1={PAD.t}
              y2={y(0)}
            />
            <circle class="spark-dot" cx={x(hover() ?? 0)} cy={y(memory()[hover() ?? 0])} r="4" />
          </Show>
          <circle class="spark-dot" cx={x(POINTS - 1)} cy={y(currentMb())} r="3.5" />
        </svg>
        <span class="spark-budget-label" style={{ top: `${(y(BUDGET) / H) * 100}%` }}>
          budget {BUDGET} MB
        </span>
        <Show when={hover() !== null}>
          <div class="spark-tip" style={{ left: `${(x(hover() ?? 0) / W) * 100}%` }}>
            <strong class="mono">{memory()[hover() ?? 0].toFixed(1)} MB</strong>
            <span>
              {POINTS - 1 - (hover() ?? 0) === 0 ? "now" : `${POINTS - 1 - (hover() ?? 0)} min ago`}
            </span>
          </div>
        </Show>
        <div class="spark-axis">
          <span>30 min ago</span>
          <span>now</span>
        </div>
      </div>
    </section>
  );
}

function Operations() {
  const [filter, setFilter] = createSignal<"all" | "errors">("all");
  const rows = () =>
    state.ops.filter((o) => filter() === "all" || (o.result !== "ok" && o.result !== "truncated"));
  const errorCount = () =>
    state.ops.filter((o) => o.result !== "ok" && o.result !== "truncated").length;
  return (
    <section class="panel ops-panel" aria-labelledby="ops-title">
      <header class="panel-head">
        <h2 id="ops-title">Recent operations</h2>
        <div class="filter" role="tablist" aria-label="Filter operations">
          <button
            type="button"
            role="tab"
            aria-selected={filter() === "all" ? "true" : "false"}
            class={filter() === "all" ? "on" : ""}
            onClick={() => setFilter("all")}
          >
            All <span class="count">{state.ops.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter() === "errors" ? "true" : "false"}
            class={filter() === "errors" ? "on" : ""}
            onClick={() => setFilter("errors")}
          >
            Errors <span class="count">{errorCount()}</span>
          </button>
        </div>
      </header>
      <p class="muted small ops-note">
        The same list agents see with <code>runnel history</code>. No connection strings, no
        returned documents.
      </p>
      <div class="ops" role="table" aria-label="Recent operations">
        <div class="ops-row ops-headrow" role="row">
          <span role="columnheader">Time</span>
          <span role="columnheader">Operation</span>
          <span role="columnheader">Where</span>
          <span role="columnheader">Result</span>
          <span role="columnheader" class="num">
            Took
          </span>
        </div>
        <For each={rows()}>
          {(o) => (
            <div
              class={`ops-row ${o.result === "ok" || o.result === "truncated" ? "" : "ops-err"}`}
              role="row"
            >
              <span role="cell" class="ops-time" title={ago(o.at, T0)}>
                {o.at < T0 - 20 * 3_600_000 ? `${dateLabel(o.at)}, ${clock(o.at)}` : clock(o.at)}
              </span>
              <span role="cell" class="ops-op">
                <span class="op-verb mono">{o.op}</span>
                <span class="mono">{o.target}</span>
              </span>
              <span role="cell" class="ops-where mono">
                {o.env === "—" ? "—" : `${o.env} / ${o.conn}${o.db ? ` / ${o.db}` : ""}`}
              </span>
              <span role="cell" class="ops-result">
                <Show
                  when={o.result === "ok" || o.result === "truncated"}
                  fallback={<code class="err-code">{o.result}</code>}
                >
                  <span>{o.detail}</span>
                  <Show when={o.result === "truncated"}>
                    <span class="tag tag-quiet">truncated</span>
                  </Show>
                </Show>
                <Show when={o.result !== "ok" && o.result !== "truncated" && o.detail}>
                  <span class="muted small">{o.detail}</span>
                </Show>
              </span>
              <span role="cell" class="num mono ops-ms">
                {o.ms >= 1000 ? `${(o.ms / 1000).toFixed(1)} s` : `${o.ms} ms`}
              </span>
            </div>
          )}
        </For>
      </div>
    </section>
  );
}

function SettingsPanel() {
  const [confirmStop, setConfirmStop] = createSignal(false);
  const num =
    (key: "idlePoolMinutes" | "idleExitMinutes" | "historyLimit", label: string) =>
    (e: Event & { currentTarget: HTMLInputElement }) => {
      const v = Number(e.currentTarget.value);
      if (!Number.isFinite(v) || v <= 0) return;
      setState((s) => {
        s.settings[key] = v;
      });
      toast(`${label} saved.`);
    };
  return (
    <section class="panel settings-panel" aria-labelledby="settings-title">
      <header class="panel-head">
        <h2 id="settings-title">Settings</h2>
        <span class="muted small">Saved as you change them</span>
      </header>
      <div class="settings">
        <label class="setting">
          <span class="setting-label">
            Close idle connection pools after
            <span class="muted small">Frees sockets and memory between bursts of agent work.</span>
          </span>
          <span class="unit-input">
            <input
              type="number"
              min="1"
              class="input mono"
              value={state.settings.idlePoolMinutes}
              onChange={num("idlePoolMinutes", "Pool idle time")}
            />
            <span>min</span>
          </span>
        </label>
        <label class="setting">
          <span class="setting-label">
            Stop the server after
            <span class="muted small">
              With no commands and no open UI. The next command starts it again.
            </span>
          </span>
          <span class="unit-input">
            <input
              type="number"
              min="1"
              class="input mono"
              value={state.settings.idleExitMinutes}
              onChange={num("idleExitMinutes", "Server idle time")}
            />
            <span>min</span>
          </span>
        </label>
        <label class="setting">
          <span class="setting-label">
            Keep operation history
            <span class="muted small">Older entries are dropped first.</span>
          </span>
          <span class="unit-input">
            <input
              type="number"
              min="10"
              step="50"
              class="input mono"
              value={state.settings.historyLimit}
              onChange={num("historyLimit", "History size")}
            />
            <span>entries</span>
          </span>
        </label>
        <div class="setting">
          <span class="setting-label">
            Appearance
            <span class="muted small">This browser only.</span>
          </span>
          <div class="filter" role="radiogroup" aria-label="Appearance">
            <For each={["system", "light", "dark"] as const}>
              {(t) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={state.settings.theme === t ? "true" : "false"}
                  class={state.settings.theme === t ? "on" : ""}
                  onClick={() =>
                    setState((s) => {
                      s.settings.theme = t;
                    })
                  }
                >
                  {t[0].toUpperCase() + t.slice(1)}
                </button>
              )}
            </For>
          </div>
        </div>
        <div class="setting setting-danger">
          <span class="setting-label">
            Stop the server now
            <span class="muted small">
              Closes every pool and this page. Any <code>runnel</code> command starts it again.
            </span>
          </span>
          <Show
            when={confirmStop()}
            fallback={
              <Button kind="ghost" icon="power" onClick={() => setConfirmStop(true)}>
                Stop server
              </Button>
            }
          >
            <span class="inline-confirm">
              <Button kind="ghost" small onClick={() => setConfirmStop(false)}>
                Keep running
              </Button>
              <Button kind="danger" small icon="power" onClick={() => setStopped(true)}>
                Stop now
              </Button>
            </span>
          </Show>
        </div>
      </div>
    </section>
  );
}

export function StoppedScreen() {
  return (
    <div class="stopped">
      <div class="stopped-card">
        <Icon name="power" size={22} />
        <h1>The server stopped</h1>
        <p>This page is disconnected. Run this to start it again and get a new link:</p>
        <pre class="cmd">
          <span class="cmd-line">
            <span class="prompt">$</span> runnel ui
          </span>
        </pre>
        <button type="button" class="linkish small" onClick={() => setStopped(false)}>
          Prototype: bring it back
        </button>
      </div>
    </div>
  );
}
