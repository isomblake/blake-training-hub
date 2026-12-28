import React, { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./supabaseClient";
import "./AnalyticsDashboard.css";

const RANGE_OPTIONS = [
  { id: "30d", label: "30D", days: 30 },
  { id: "90d", label: "90D", days: 90 },
  { id: "1y", label: "1Y", days: 365 },
  { id: "all", label: "All", days: null }
];

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "strength", label: "Strength" },
  { id: "volume", label: "Volume" },
  { id: "longevity", label: "Longevity" },
  { id: "body", label: "Body & health" },
  { id: "consistency", label: "Consistency" }
];

const MUSCLE_LABELS = {
  front_delts: "Front delts",
  abs: "Abs",
  biceps: "Biceps",
  calves: "Calves",
  chest: "Chest",
  forearms: "Forearms",
  glutes: "Glutes",
  hamstrings: "Hamstrings",
  lats: "Lats",
  quads: "Quads",
  rear_delts: "Rear delts",
  side_delts: "Side delts",
  triceps: "Triceps",
  upper_back: "Upper back"
};

function toLocalDateString(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function parseLocalDate(value) {
  if (!value) return null;
  const parts = String(value).slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
}

function dateOffset(days, fromDate) {
  const date = fromDate ? new Date(fromDate) : new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return toLocalDateString(date);
}

function formatDate(value, options) {
  const date = parseLocalDate(value);
  if (!date) return "—";
  return date.toLocaleDateString("en-US", options || { month: "short", day: "numeric", year: "numeric" });
}

function formatNumber(value, digits) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString("en-US", {
    maximumFractionDigits: digits == null ? 0 : digits,
    minimumFractionDigits: digits == null ? 0 : digits
  });
}

function formatDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (!hours) return mins + "m";
  return hours + "h " + String(mins).padStart(2, "0") + "m";
}

function formatHours(minutes) {
  return ((Number(minutes) || 0) / 60).toFixed(1);
}

function normalizeMuscle(value) {
  if (!value) return "";
  return String(value).trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function muscleLabel(value) {
  const key = normalizeMuscle(value);
  return MUSCLE_LABELS[key] || key.replace(/_/g, " ").replace(/\b\w/g, function(letter) { return letter.toUpperCase(); });
}

function getWeekStart(dateString) {
  const date = parseLocalDate(dateString);
  if (!date) return null;
  const day = date.getDay();
  date.setDate(date.getDate() - (day === 0 ? 6 : day - 1));
  return toLocalDateString(date);
}

function getMonthKey(dateString) {
  return String(dateString || "").slice(0, 7);
}

function parseSetRir(notes) {
  if (!notes) return null;
  const match = String(notes).split("|").find(function(part) { return part.indexOf("rir:") === 0; });
  if (!match) return null;
  const value = Number(match.slice(4));
  return Number.isFinite(value) ? value : null;
}

function enrichSessions(sessions) {
  return (sessions || [])
    .filter(function(session) {
      return session && session.status === "completed" && session.date;
    })
    .map(function(session) {
      const sets = (session.sets || []).map(function(set) {
        const exercise = set.exercises || {};
        const weight = Number(set.weight) || 0;
        const reps = Number(set.reps) || 0;
        const cableRatio = Math.max(1, Number(exercise.cable_ratio) || 1);
        return {
          id: set.id,
          exerciseId: set.exercise_id,
          exerciseName: exercise.name || "Unknown exercise",
          muscleGroup: normalizeMuscle(exercise.muscle_group),
          cableRatio: cableRatio,
          weight: weight,
          effectiveLoad: weight / cableRatio,
          reps: reps,
          setNumber: Number(set.set_number) || 0,
          rpe: set.rpe == null ? null : Number(set.rpe),
          rir: parseSetRir(set.notes),
          setDurationSeconds: Number(set.set_duration_seconds) || 0,
          createdAt: set.created_at || null
        };
      });
      return {
        id: session.id,
        date: String(session.date).slice(0, 10),
        trainingEra: String(session.date).slice(0, 10) < "2026-04-06" ? "Force USA Era" : "RP Era",
        weekNumber: session.week_number,
        mesocycleId: session.mesocycle_id,
        notes: session.notes || "",
        durationMinutes: session.duration_minutes == null ? null : Number(session.duration_minutes),
        sets: sets,
        setCount: sets.length,
        reps: sets.reduce(function(total, set) { return total + (set.reps > 0 ? set.reps : 0); }, 0)
      };
    })
    .sort(function(a, b) { return a.date.localeCompare(b.date); });
}

function getE1rm(set) {
  if (!set || set.effectiveLoad <= 0 || set.reps < 3 || set.reps > 10) return null;
  return set.effectiveLoad * (1 + set.reps / 30);
}
function getRangeStart(rangeId) {
  const option = RANGE_OPTIONS.find(function(item) { return item.id === rangeId; });
  return option && option.days ? dateOffset(option.days - 1) : "0000-01-01";
}

function getSetsInSessions(sessions) {
  return sessions.reduce(function(all, session) {
    return all.concat(session.sets.map(function(set) {
      return Object.assign({}, set, {
        sessionId: session.id,
        date: session.date,
        sessionDuration: session.durationMinutes,
        mesocycleId: session.mesocycleId,
        weekNumber: session.weekNumber
      });
    }));
  }, []);
}

function getWeeklySetMap(sessions) {
  const map = {};
  sessions.forEach(function(session) {
    const week = getWeekStart(session.date);
    if (!week) return;
    if (!map[week]) map[week] = { week: week, sessions: {}, sets: 0, reps: 0 };
    map[week].sessions[session.id] = true;
    session.sets.forEach(function(set) {
      if (set.reps <= 0) return;
      map[week].sets += 1;
      map[week].reps += set.reps;
    });
  });
  return Object.keys(map).sort().map(function(key) {
    const item = map[key];
    return {
      week: item.week,
      sessions: Object.keys(item.sessions).length,
      sets: item.sets,
      reps: item.reps
    };
  });
}

function getMaxWeeklyStreak(weeklyRows) {
  const activeWeeks = new Set(weeklyRows.map(function(row) { return row.week; }));
  const keys = Array.from(activeWeeks).sort();
  let best = 0;
  let current = 0;
  let previous = null;
  keys.forEach(function(key) {
    const date = parseLocalDate(key);
    if (previous) {
      const expected = new Date(previous);
      expected.setDate(expected.getDate() + 7);
      current = toLocalDateString(expected) === key ? current + 1 : 1;
    } else {
      current = 1;
    }
    previous = date;
    best = Math.max(best, current);
  });
  return best;
}

function getMonthlyRows(sessions, count) {
  const map = {};
  sessions.forEach(function(session) {
    const key = getMonthKey(session.date);
    if (!map[key]) map[key] = { month: key, sessions: 0, sets: 0, minutes: 0 };
    map[key].sessions += 1;
    map[key].sets += session.setCount;
    map[key].minutes += session.durationMinutes || 0;
  });
  const keys = Object.keys(map).sort();
  return keys.slice(-count).map(function(key) {
    const date = parseLocalDate(key + "-01");
    return Object.assign({}, map[key], {
      label: date ? date.toLocaleDateString("en-US", { month: "short" }) : key
    });
  });
}

function getExerciseMuscleCredits(set) {
  const name = String(set.exerciseName || "").toLowerCase();
  const primaryFallback = normalizeMuscle(set.muscleGroup);
  let primary = primaryFallback;
  let secondary = "";

  if (/lateral raise|upright row/.test(name)) {
    primary = "side_delts";
  } else if (/rear delt|face pull|facepull/.test(name)) {
    primary = "rear_delts";
  } else if (/pulldown|chin.?up/.test(name)) {
    primary = "lats";
    secondary = "upper_back";
  } else if (/row/.test(name)) {
    primary = "upper_back";
    secondary = "lats";
  } else if (/bench dips?/.test(name)) {
    primary = "triceps";
  } else if (/bench|chest press|chest fly|chest crossover|chest cross|chest.*fly|fly \(/.test(name)) {
    primary = "chest";
    if (/bench|press/.test(name)) secondary = "triceps";
  } else if (/front raise/.test(name)) {
    primary = "front_delts";
  } else if (/shoulder press|barbell press|push press|landmine.*press|press.*landmine/.test(name)) {
    primary = "front_delts";
    secondary = "side_delts";
  } else if (/front elevated/.test(name) && /lunge/.test(name)) {
    primary = "glutes";
    secondary = "quads";
  } else if (/front squat|back squat|hack squat|goblet squat|cossack squat|sumo squat|split squat|bulgarian|reverse lunge|\blunge\b|single leg squat|leg extension|thruster/.test(name)) {
    primary = "quads";
    secondary = "glutes";
  } else if (/hip thrust|glute kickback|glute pull through/.test(name)) {
    primary = "glutes";
    if (/pull through/.test(name)) secondary = "hamstrings";
  } else if (/rdl|romanian deadlift|stiff.?leg deadlift|good morning|leg curl|deadlift/.test(name)) {
    primary = "hamstrings";
    secondary = "glutes";
  } else if (/curl/.test(name)) {
    primary = "biceps";
    if (/hammer/.test(name)) secondary = "forearms";
  } else if (/tricep|pushdown|dip/.test(name)) {
    primary = "triceps";
  } else if (/calf raise/.test(name)) {
    primary = "calves";
  } else if (/crunch|knee raise|leg raise|plank|pallof/.test(name)) {
    primary = "abs";
  }
  if (!primary) return [];
  return secondary && secondary !== primary ? [{ muscle: primary, credit: 1 }, { muscle: secondary, credit: 0.5 }] : [{ muscle: primary, credit: 1 }];
}

function getMuscleVolumes(sessions, landmarks) {
  const cutoff = dateOffset(27);
  const map = {};
  sessions.forEach(function(session) {
    if (session.date < cutoff) return;
    session.sets.forEach(function(set) {
      if (set.reps <= 0) return;
      getExerciseMuscleCredits(set).forEach(function(credit) {
        if (!map[credit.muscle]) map[credit.muscle] = { muscle: credit.muscle, sets: 0, primarySets: 0, secondarySets: 0, sessions: {} };
        map[credit.muscle].sets += credit.credit;
        if (credit.credit === 1) map[credit.muscle].primarySets += 1;
        else map[credit.muscle].secondarySets += 0.5;
        map[credit.muscle].sessions[session.id] = true;
      });
    });
  });
  (landmarks || []).forEach(function(item) {
    const key = normalizeMuscle(item.muscle_group);
    if (!key) return;
    if (!map[key]) map[key] = { muscle: key, sets: 0, primarySets: 0, secondarySets: 0, sessions: {} };
  });
  return Object.keys(map).map(function(key) {
    const item = map[key];
    const landmark = (landmarks || []).find(function(row) { return normalizeMuscle(row.muscle_group) === key; }) || {};
    const setsPerWeek = item.sets / 4;
    const mev = Number(landmark.mev_sets) || 0;
    const mav = Number(landmark.mav_sets) || 0;
    const mrv = Number(landmark.mrv_sets) || 0;
    let status = "No landmark";
    if (mrv > 0) {
      if (setsPerWeek < mev) status = "Below MEV";
      else if (setsPerWeek <= mav) status = "MEV–MAV";
      else if (setsPerWeek <= mrv) status = "MAV–MRV";
      else status = "Above MRV";
    }
    return {
      muscle: key,
      label: muscleLabel(key),
      sets28: item.sets,
      primarySets28: item.primarySets,
      secondarySets28: item.secondarySets,
      setsPerWeek: setsPerWeek,
      frequency28: Object.keys(item.sessions).length,
      mev: mev,
      mav: mav,
      mrv: mrv,
      status: status
    };
  }).sort(function(a, b) { return b.setsPerWeek - a.setsPerWeek; });
}

function MetricCard(props) {
  return (
    <div className={"ad-metric-card " + (props.className || "")}>
      <div className="ad-metric-label">{props.label}</div>
      <div className="ad-metric-value">{props.value}</div>
      {props.detail ? <div className="ad-metric-detail">{props.detail}</div> : null}
      {props.accent ? <span className="ad-metric-accent" style={{ background: props.accent }} /> : null}
    </div>
  );
}

function Panel(props) {
  return (
    <section className={"ad-panel " + (props.className || "")}>
      {(props.title || props.subtitle || props.action) ? (
        <div className="ad-panel-head">
          <div>
            {props.eyebrow ? <div className="ad-eyebrow">{props.eyebrow}</div> : null}
            {props.title ? <h3>{props.title}</h3> : null}
            {props.subtitle ? <p>{props.subtitle}</p> : null}
          </div>
          {props.action || null}
        </div>
      ) : null}
      {props.children}
    </section>
  );
}

function EmptyState(props) {
  return (
    <div className="ad-empty">
      <div className="ad-empty-mark">—</div>
      <div className="ad-empty-title">{props.title || "Not enough data yet"}</div>
      <div className="ad-empty-copy">{props.copy || "More completed workouts will make this view useful."}</div>
    </div>
  );
}

function BarRow(props) {
  const width = props.max > 0 ? Math.max(0, Math.min(100, props.value / props.max * 100)) : 0;
  return (
    <div className="ad-bar-row">
      <div className="ad-bar-top">
        <span>{props.label}</span>
        <strong>{props.valueLabel || formatNumber(props.value)}</strong>
      </div>
      <div className="ad-bar-track">
        <div className="ad-bar-fill" style={{ width: width + "%", background: props.color || "var(--ad-accent)" }} />
      </div>
    </div>
  );
}

function LineChart(props) {
  const points = (props.items || []).filter(function(item) { return item && Number.isFinite(Number(item.value)); });
  if (points.length < 2) {
    return <EmptyState title="Trend not available yet" copy="At least two recorded data points are needed to draw a trend." />;
  }
  const width = 640;
  const height = 180;
  const padLeft = 18;
  const padRight = 18;
  const padTop = 22;
  const padBottom = 30;
  const values = points.map(function(item) { return Number(item.value); });
  let min = Math.min.apply(null, values);
  let max = Math.max.apply(null, values);
  const spread = max - min || Math.max(Math.abs(max) * 0.08, 1);
  min -= spread * 0.18;
  max += spread * 0.18;
  const xStep = (width - padLeft - padRight) / Math.max(points.length - 1, 1);
  const yFor = function(value) {
    return padTop + (1 - (value - min) / (max - min)) * (height - padTop - padBottom);
  };
  const coords = points.map(function(item, index) {
    return {
      x: padLeft + index * xStep,
      y: yFor(Number(item.value))
    };
  });
  const path = coords.map(function(point, index) {
    return (index === 0 ? "M" : "L") + point.x.toFixed(1) + "," + point.y.toFixed(1);
  }).join(" ");
  const area = path + " L" + coords[coords.length - 1].x.toFixed(1) + "," + (height - padBottom) +
    " L" + coords[0].x.toFixed(1) + "," + (height - padBottom) + " Z";
  return (
    <div className="ad-chart-wrap">
      <svg className="ad-line-chart" viewBox={"0 0 " + width + " " + height} role="img" aria-label={props.label || "Trend chart"}>
        {[0, 0.5, 1].map(function(tick) {
          const y = padTop + tick * (height - padTop - padBottom);
          return <line key={tick} x1={padLeft} x2={width - padRight} y1={y} y2={y} className="ad-grid-line" />;
        })}
        <path d={area} className="ad-chart-area" style={{ fill: props.color || "var(--ad-accent)" }} />
        <path d={path} className="ad-chart-line" style={{ stroke: props.color || "var(--ad-accent)" }} />
        {coords.map(function(point, index) {
          return <circle key={index} cx={point.x} cy={point.y} r="3.3" className="ad-chart-dot" style={{ fill: props.color || "var(--ad-accent)" }} />;
        })}
        <text x={padLeft} y={height - 8} className="ad-chart-label">{formatDate(points[0].date, { month: "short", day: "numeric" })}</text>
        <text x={width - padRight} y={height - 8} textAnchor="end" className="ad-chart-label">{formatDate(points[points.length - 1].date, { month: "short", day: "numeric" })}</text>
        <text x={padLeft} y={13} className="ad-chart-label">{formatNumber(max, props.digits == null ? 0 : props.digits)}</text>
        <text x={width - padRight} y={13} textAnchor="end" className="ad-chart-label">{formatNumber(min, props.digits == null ? 0 : props.digits)}</text>
      </svg>
    </div>
  );
}

function ActivityCalendar(props) {
  const end = parseLocalDate(toLocalDateString(new Date()));
  const start = new Date(end);
  start.setDate(start.getDate() - 90);
  const startKey = toLocalDateString(start);
  const activity = {};
  (props.sessions || []).forEach(function(session) {
    if (session.date < startKey) return;
    activity[session.date] = (activity[session.date] || 0) + 1;
  });
  const firstMonday = getWeekStart(startKey);
  const weeks = [];
  let cursor = parseLocalDate(firstMonday);
  while (cursor && cursor <= end) {
    const week = [];
    for (let day = 0; day < 7; day += 1) {
      const key = toLocalDateString(cursor);
      const future = cursor > end;
      const count = future ? 0 : (activity[key] || 0);
      week.push({ date: key, count: count, future: future });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(week);
  }
  return (
    <div className="ad-calendar-block">
      <div className="ad-calendar-months"><span>Last 13 weeks</span><span>{formatDate(startKey, { month: "short", day: "numeric" })} – today</span></div>
      <div className="ad-calendar">
        {weeks.map(function(week, index) {
          return (
            <div className="ad-calendar-week" key={index}>
              {week.map(function(day) {
                return (
                  <div
                    key={day.date}
                    className={"ad-calendar-day " + (day.count ? "is-active level-" + Math.min(day.count, 3) : "") + (day.future ? " is-future" : "")}
                    title={day.future ? undefined : formatDate(day.date) + ": " + day.count + " completed workout" + (day.count === 1 ? "" : "s")}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="ad-calendar-legend"><span>Rest</span><i /><i /><i /><span>Workout</span></div>
    </div>
  );
}

function OverviewView(props) {
  const sessions = props.sessions;
  const sets = getSetsInSessions(sessions);
  const minutes = sessions.reduce(function(total, session) {
    return total + (session.durationMinutes || 0);
  }, 0);
  const weeklyRows = getWeeklySetMap(sessions);
  const rangeLabel = props.range === "all" ? "All recorded time" : "Selected period";
  const muscleRows = getMuscleVolumes(props.allSessions, props.landmarks).slice(0, 6);
  const recentExercises = props.exerciseStats.slice(0, 4);
  const activeWeeks = weeklyRows.length;
  const last7 = props.allSessions.filter(function(session) { return session.date >= dateOffset(6); }).length;
  const currentWeekKey = getWeekStart(toLocalDateString(new Date()));
  const currentWeek = weeklyRows.find(function(row) { return row.week === currentWeekKey; }) || { sessions: 0, sets: 0 };

  return (
    <div className="ad-view">
      <div className="ad-hero">
        <div className="ad-hero-copy">
          <div className="ad-eyebrow">YOUR TRAINING, IN PERSPECTIVE</div>
          <h2>Consistency compounds.</h2>
          <p>A clear view of the work behind your progress — from this training block to the long run.</p>
        </div>
        <div className="ad-hero-stat">
          <span>Training time · selected period</span>
          <strong>{formatHours(minutes)}<small>h</small></strong>
          <em>{formatNumber(sessions.length)} completed sessions</em>
        </div>
        <div className="ad-hero-orbit ad-hero-orbit-one" />
        <div className="ad-hero-orbit ad-hero-orbit-two" />
      </div>

      <div className="ad-section-intro">
        <div><span className="ad-eyebrow">{rangeLabel.toUpperCase()}</span><h3>Training summary</h3></div>
        <div className="ad-muted-note">{sessions.length ? formatDate(sessions[0].date) + " – " + formatDate(sessions[sessions.length - 1].date) : "No sessions in this period"}</div>
      </div>

      <div className="ad-metric-grid">
        <MetricCard label="Completed workouts" value={formatNumber(sessions.length)} detail={last7 + " in the last 7 days"} accent="var(--ad-cyan)" />
        <MetricCard label="Logged sets" value={formatNumber(sets.length)} detail={formatNumber(sets.reduce(function(total, set) { return total + (set.reps > 0 ? set.reps : 0); }, 0)) + " total reps"} accent="var(--ad-violet)" />
        <MetricCard label="Average session" value={sessions.length && sessions.some(function(session) { return session.durationMinutes != null; }) ? formatDuration(minutes / sessions.filter(function(session) { return session.durationMinutes != null; }).length) : "—"} detail="Recorded session duration" accent="var(--ad-lime)" />
        <MetricCard label="Active weeks" value={formatNumber(activeWeeks)} detail={weeklyRows.length ? "Across the selected period" : "No active weeks yet"} accent="var(--ad-amber)" />
      </div>

      <div className="ad-content-grid ad-overview-grid">
        <Panel title="Training rhythm" subtitle="Your workout frequency over the last 13 weeks" className="ad-span-2">
          <ActivityCalendar sessions={props.allSessions} />
          <div className="ad-inline-stats">
            <div><strong>{last7}</strong><span>Workouts · 7 days</span></div>
            <div><strong>{currentWeek ? currentWeek.sessions : 0}</strong><span>Workouts · this week</span></div>
            <div><strong>{weeklyRows.length ? weeklyRows[weeklyRows.length - 1].sets : 0}</strong><span>Sets · this week</span></div>
          </div>
        </Panel>

        <Panel title="Volume by muscle" subtitle="Average weekly effective sets · last 28 days" action={<button type="button" className="ad-text-link ad-detail-button" onClick={function() { props.onNavigate("volume"); }}>Volume detail →</button>}>
          {muscleRows.length ? (
            <div className="ad-bars-list">
              {muscleRows.map(function(row) {
                return <BarRow key={row.muscle} label={row.label} value={row.setsPerWeek} max={Math.max(10, ...muscleRows.map(function(item) { return item.setsPerWeek; }))} valueLabel={row.setsPerWeek.toFixed(1) + " / wk"} />;
              })}
            </div>
          ) : <EmptyState copy="Muscle-group labels will appear when completed sets are mapped to an exercise." />}
          <div className="ad-footnote">Logged resistance-training sets receive 1.0 primary credit and at most one 0.5 secondary credit. Non-resistance activity is not counted as muscle-volume sets. This is a practical estimate, not a precise physiological measurement.</div>
        </Panel>

        <Panel title="Strength at a glance" subtitle="Most frequently trained exercises in this period" action={<button type="button" className="ad-text-link ad-detail-button" onClick={function() { props.onNavigate("strength"); }}>Strength detail →</button>}>
          {recentExercises.length ? (
            <div className="ad-list">
              {recentExercises.map(function(item) {
                return (
                  <div className="ad-list-row" key={item.name}>
                    <div className="ad-list-main">
                      <strong>{item.name}</strong>
                      <span>{item.sessions} sessions · {item.sets} sets</span>
                    </div>
                    <div className="ad-list-value">
                      <strong>{item.latestE1rm ? formatNumber(item.latestE1rm, 0) + " lb" : "—"}</strong>
                      <span>est. 1RM</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <EmptyState copy="Exercise records will appear after completed workouts." />}
          <div className="ad-footnote">Estimated 1RM is a trend estimate, not a tested maximum.</div>
        </Panel>
      </div>
    </div>
  );
}

function StrengthView(props) {
  const stats = props.eraExerciseStats || [];
  const muscleOrder = ["Chest", "Back", "Shoulders", "Biceps", "Triceps", "Quads", "Hamstrings", "Glutes", "Calves", "Core", "Other"];
  function getExerciseCategory(name, muscleGroup) {
    const group = String(muscleGroup || "").trim().toLowerCase().replace(/[\\s-]+/g, "_");
    const groupMap = {
      chest: "Chest", lats: "Back", upper_back: "Back",
      front_delts: "Shoulders", side_delts: "Shoulders", rear_delts: "Shoulders",
      biceps: "Biceps", triceps: "Triceps", quads: "Quads",
      hamstrings: "Hamstrings", glutes: "Glutes", calves: "Calves", abs: "Core"
    };
    if (groupMap[group]) return groupMap[group];
    const n = String(name || "").toLowerCase();
    if (/bench|incline press|chest press|chest fly|chest crossover|chest cross|chest.*fly/.test(n)) return "Chest";
    if (/pulldown|chin.?up|row/.test(n)) return "Back";
    if (/lateral raise|upright row|rear delt|face pull|facepull|front raise|shoulder press|barbell press|push press|landmine.*press|press.*landmine/.test(n)) return "Shoulders";
    if (/curl/.test(n)) return "Biceps";
    if (/tricep|pushdown|dip/.test(n)) return "Triceps";
    if (/front squat|back squat|hack squat|goblet squat|cossack squat|sumo squat|split squat|bulgarian|reverse lunge|\\blunge\\b|single leg squat|leg extension|thruster/.test(n)) return "Quads";
    if (/rdl|romanian deadlift|stiff.?leg deadlift|good morning|leg curl|deadlift/.test(n)) return "Hamstrings";
    if (/hip thrust|glute kickback|glute pull through/.test(n)) return "Glutes";
    if (/calf raise/.test(n)) return "Calves";
    if (/crunch|knee raise|leg raise|plank|pallof/.test(n)) return "Core";
    return "Other";
  }
  const orderedStats = stats.slice().sort(function(a, b) {
    const ca = getExerciseCategory(a.name, a.muscleGroup), cb = getExerciseCategory(b.name, b.muscleGroup);
    const group = muscleOrder.indexOf(ca) - muscleOrder.indexOf(cb);
    if (group !== 0) return group;
    const name = a.name.localeCompare(b.name);
    if (name !== 0) return name;
    return a.era.localeCompare(b.era);
  });
  const explorerRef = useRef(null);
  const [selectedKey, setSelectedKey] = useState(orderedStats.length ? orderedStats[0].key : "");
  useEffect(function() {
    if (!orderedStats.some(function(item) { return item.key === selectedKey; }) && orderedStats.length) setSelectedKey(orderedStats[0].key);
  }, [orderedStats, selectedKey]);
  const selected = stats.find(function(item) { return item.key === selectedKey; }) || null;
  const history = selected ? selected.history : [];
  const latest = history.length ? history[history.length - 1] : null;
  const first = history.length ? history[0] : null;
  const change = history.length > 1 && first && latest && first.bestE1rm > 0 ? (latest.bestE1rm / first.bestE1rm - 1) * 100 : null;
  const personalRecords = stats.filter(function(item) { return item.bestE1rm > 0; }).slice().sort(function(a, b) {
    return b.lastDate.localeCompare(a.lastDate);
  }).slice(0, 8);
  return (
    <div className="ad-view">
      <div className="ad-section-intro">
        <div><span className="ad-eyebrow">EXERCISE PERFORMANCE</span><h3>Strength progression</h3></div>
        <div className="ad-muted-note">Era-separated comparisons · reconstructed by date</div>
      </div>
      {!stats.length ? <EmptyState title="No strength history yet" copy="Completed sets with a recorded load will appear here." /> : (
        <>
          <div ref={explorerRef} className="ad-explorer-anchor">
          <Panel title="Exercise explorer" subtitle="Choose a movement and training era to inspect progression" className="ad-explorer">
            <div className="ad-select-wrap">
              <select value={selectedKey} onChange={function(event) { setSelectedKey(event.target.value); }} aria-label="Choose exercise and training era">
                {orderedStats.map(function(item) { return <option key={item.key} value={item.key}>{getExerciseCategory(item.name, item.muscleGroup)} · {item.name} — {item.era}</option>; })}
              </select>
              <span>⌄</span>
            </div>
            {selected ? (
              <>
                <div className="ad-lift-header">
                  <div><span className="ad-eyebrow">{selected.era.toUpperCase()} · BEST ESTIMATED PERFORMANCE</span><div className="ad-lift-number">{selected.bestE1rm > 0 ? <>{formatNumber(selected.bestE1rm, 1)}<small> lb</small></> : "—"}</div><span className="ad-muted-note">{selected.bestE1rm > 0 ? "Estimated 1RM · effective load scale" : "No qualifying 3–10 rep sets recorded"}</span></div>
                  <div className={"ad-change-pill " + (change == null ? "" : change >= 0 ? "is-positive" : "is-negative")}>{change == null ? "Insufficient trend" : (change >= 0 ? "+" : "") + change.toFixed(1) + "%"}<span>earliest → latest within era</span></div>
                </div>
                <div className="ad-lift-metrics">
                  <div><span>Heaviest effective set</span><strong>{selected.heaviestEffectiveLoad ? formatNumber(selected.heaviestEffectiveLoad, 1) + " lb" : "—"}</strong></div>
                  <div><span>Best rep set</span><strong>{formatNumber(selected.bestReps)} reps</strong></div>
                  <div><span>Sessions logged</span><strong>{formatNumber(selected.sessions)}</strong></div>
                </div>
                <div className="ad-chart-heading"><strong>Estimated 1RM trend</strong><span>{history.length} qualifying sessions · {selected.era}</span></div>
                {history.length ? <LineChart items={history.map(function(item) { return { date: item.date, value: item.bestE1rm }; })} color="var(--ad-cyan)" label="Estimated one rep max trend" digits={1} /> : <EmptyState title="No qualifying 1RM data" copy="This exercise has training history, but no recorded sets in the 3–10 rep range. A set in that range is needed for an estimated 1RM." />}
                <div className="ad-footnote">Training eras are reconstructed from dates: Force USA before Apr 6, 2026; RP Era from Apr 6, 2026 onward, based on the start of the corresponding training block. This is an analytical label, not native session metadata. Compare trends within the same exercise and era; e1RM is estimated, uses 3–10 rep sets, and cable loads are adjusted for the 2:1 system.</div>
              </>
            ) : null}
          </Panel>
          </div>
          <Panel title="Recent exercise records" subtitle="Latest best estimates within each era · not ranked across exercises">
            <div className="ad-list">
              {personalRecords.map(function(item) {
                return (
                  <button type="button" className="ad-record-row" key={item.key} onClick={function() { setSelectedKey(item.key); explorerRef.current && explorerRef.current.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
                    <span className="ad-record-rank">PR</span>
                    <span className="ad-list-main"><strong>{item.name}</strong><span>{item.era} · {item.sessions} sessions · last trained {formatDate(item.lastDate, { month: "short", day: "numeric" })}</span></span>
                    <strong className="ad-record-value">{formatNumber(item.bestE1rm, 1)} lb</strong>
                    <span className="ad-chevron">›</span>
                  </button>
                );
              })}
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}

function VolumeView(props) {
  const volumes = getMuscleVolumes(props.allSessions, props.landmarks);
  const maximum = Math.max(1, ...volumes.map(function(item) { return item.mrv || item.setsPerWeek; }));
  const weeks = getWeeklySetMap(props.rangeSessions).slice(-8);
  const allSets = getSetsInSessions(props.allSessions);
  const exerciseInstances = {};
  allSets.forEach(function(set) {
    const key = set.sessionId + "::" + set.exerciseId;
    if (!exerciseInstances[key]) exerciseInstances[key] = { rir: null };
    if (set.rir != null) exerciseInstances[key].rir = set.rir;
  });
  const rirObserved = Object.values(exerciseInstances).filter(function(item) { return item.rir != null; });
  const rirSets = rirObserved.length;
  const rirCoverage = Object.keys(exerciseInstances).length ? rirSets / Object.keys(exerciseInstances).length * 100 : 0;
  const averageRir = rirObserved.length ? rirObserved.reduce(function(total, item) { return total + item.rir; }, 0) / rirObserved.length : null;
  const maxWeekly = Math.max(1, ...weeks.map(function(item) { return item.sets; }));
  return (
    <div className="ad-view">
      <div className="ad-section-intro">
        <div><span className="ad-eyebrow">HYPERTROPHY DOSE</span><h3>Volume & muscle balance</h3></div>
        <div className="ad-muted-note">Rolling 4-week average</div>
      </div>
      <div className="ad-volume-note">
        <div className="ad-volume-note-mark">i</div>
        <p>These comparisons use your saved MEV, MAV, and MRV landmarks. They are planning references, not fixed biological limits. Your logged resistance-training sets are counted using 1.0 primary credit and at most one 0.5 secondary credit. Walking and stretching are not included as muscle-volume sets.</p>
      </div>
      {!volumes.length ? <EmptyState title="No volume data yet" /> : (
        <Panel title="Weekly sets by muscle" subtitle="Estimated effective sets per week across the last 28 days">
          <div className="ad-volume-legend"><span><i className="ad-dot ad-dot-mev" /> MEV</span><span><i className="ad-dot ad-dot-mav" /> MAV</span><span><i className="ad-dot ad-dot-mrv" /> MRV</span></div>
          <div className="ad-volume-list">
            {volumes.map(function(item) {
              const fill = Math.min(100, item.setsPerWeek / maximum * 100);
              const mev = item.mev / maximum * 100;
              const mav = item.mav / maximum * 100;
              const mrv = item.mrv / maximum * 100;
              let statusClass = "is-neutral";
              if (item.status === "Below MEV") statusClass = "is-low";
              else if (item.status === "MEV–MAV") statusClass = "is-target";
              else if (item.status === "MAV–MRV") statusClass = "is-high";
              else if (item.status === "Above MRV") statusClass = "is-over";
              return (
                <div className="ad-volume-row" key={item.muscle}>
                  <div className="ad-volume-row-head">
                    <strong>{item.label}</strong>
                    <span className={"ad-volume-status " + statusClass}>{item.status}</span>
                  </div>
                  <div className="ad-volume-scale">
                    <div className="ad-volume-band band-mev" style={{ left: "0%", width: mev + "%" }} />
                    <div className="ad-volume-band band-mav" style={{ left: mev + "%", width: Math.max(0, mav - mev) + "%" }} />
                    <div className="ad-volume-band band-mrv" style={{ left: mav + "%", width: Math.max(0, mrv - mav) + "%" }} />
                    <div className="ad-volume-current" style={{ width: fill + "%" }} />
                  </div>
                  <div className="ad-volume-row-foot">
                    <span>{item.setsPerWeek.toFixed(1)} sets / wk</span>
                    <span>{item.frequency28 ? item.frequency28 + " sessions / 28d" : "No recent sessions"}</span>
                    <span>{item.mev} / {item.mav} / {item.mrv}</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="ad-footnote">Reference labels show MEV / MAV / MRV. Empty or low-volume groups are retained so gaps are visible.</div>
        </Panel>
      )}
      <Panel title="Weekly training volume" subtitle="Total logged sets across recent active training weeks">
        {weeks.length ? (
          <div className="ad-week-bars">
            {weeks.map(function(week) {
              return (
                <div className="ad-week-col" key={week.week}>
                  <strong>{week.sets}</strong>
                  <div className="ad-week-bar-track"><div style={{ height: (week.sets / maxWeekly * 100) + "%" }} /></div>
                  <span>{formatDate(week.week, { month: "short", day: "numeric" })}</span>
                </div>
              );
            })}
          </div>
        ) : <EmptyState copy="Weekly totals appear after completed sessions." />}
      </Panel>
      <Panel title="Effort tracking" subtitle="Final-set RIR observations by exercise">
        <div className="ad-effort-summary">
          <strong>{formatNumber(rirSets)}<small> / {formatNumber(Object.keys(exerciseInstances).length)} exercises</small></strong>
          <span>{rirCoverage.toFixed(0)}% exercise-level coverage{averageRir != null ? " · average " + averageRir.toFixed(1) + " RIR" : ""}</span>
        </div>
        <div className="ad-effort-track"><div style={{ width: rirCoverage + "%" }} /></div>
        <div className="ad-footnote">Session-level RIR is a planned target, not a substitute for actual set effort. No RPE values are currently recorded. RIR is recorded on the final set of an exercise. Coverage and average RIR use exercise-level observations, not individual-set denominators. The dashboard does not infer effort where it was not saved.</div>
      </Panel>
    </div>
  );
}

function LongevityView(props) {
  const sessions = props.allSessions;
  const sets = getSetsInSessions(sessions);
  const totalMinutes = sessions.reduce(function(total, session) { return total + (session.durationMinutes || 0); }, 0);
  const totalReps = sessions.reduce(function(total, session) { return total + session.reps; }, 0);
  const weeklyRows = getWeeklySetMap(sessions);
  const monthlyRows = getMonthlyRows(sessions, 12);
  const maxMonth = Math.max(1, ...monthlyRows.map(function(row) { return row.minutes; }));
  const streak = getMaxWeeklyStreak(weeklyRows);
  const activeWeeks = weeklyRows.length;
  const nextMilestone = Math.max(150, Math.ceil((totalMinutes / 60 + 0.01) / 50) * 50);
  const progress = Math.min(100, totalMinutes / 60 / nextMilestone * 100);
  const firstDate = sessions.length ? sessions[0].date : null;
  const lastDate = sessions.length ? sessions[sessions.length - 1].date : null;
  const sessionsWithDuration = sessions.filter(function(session) { return session.durationMinutes != null; }).length;
  const avgMinutes = sessionsWithDuration ? totalMinutes / sessionsWithDuration : 0;

  return (
    <div className="ad-view">
      <div className="ad-section-intro">
        <div><span className="ad-eyebrow">THE LONG GAME</span><h3>Your training ledger</h3></div>
        <div className="ad-muted-note">{firstDate && lastDate ? formatDate(firstDate) + " – " + formatDate(lastDate) : "No completed sessions yet"}</div>
      </div>
      <div className="ad-lifetime-hero">
        <div className="ad-lifetime-main">
          <span className="ad-eyebrow">TOTAL TIME INVESTED</span>
          <div className="ad-lifetime-number">{formatHours(totalMinutes)}<small> hours</small></div>
          <p>Recorded time spent in completed training sessions.</p>
        </div>
        <div className="ad-lifetime-ring" style={{ "--ad-progress": progress + "%" }}>
          <div><strong>{progress.toFixed(0)}%</strong><span>to {nextMilestone}h</span></div>
        </div>
      </div>
      <div className="ad-metric-grid ad-lifetime-grid">
        <MetricCard label="Workouts completed" value={formatNumber(sessions.length)} detail="All-time in this app" accent="var(--ad-cyan)" />
        <MetricCard label="Total logged sets" value={formatNumber(sets.length)} detail="All-time in this app" accent="var(--ad-violet)" />
        <MetricCard label="Total repetitions" value={formatNumber(totalReps)} detail="All-time in this app" accent="var(--ad-lime)" />
        <MetricCard label="Average workout" value={formatDuration(avgMinutes)} detail="Recorded duration" accent="var(--ad-amber)" />
      </div>
      <div className="ad-content-grid">
        <Panel title="Consistency over time" subtitle="A training week counts when at least one completed session is recorded">
          <div className="ad-consistency-stats">
            <div><strong>{formatNumber(activeWeeks)}</strong><span>Active weeks</span></div>
            <div><strong>{formatNumber(streak)}</strong><span>Best weekly streak</span></div>
            <div><strong>{formatNumber(weeklyRows.length ? sessions.length / activeWeeks : 0, 1)}</strong><span>Sessions per active week</span></div>
          </div>
          <ActivityCalendar sessions={sessions} />
        </Panel>
        <Panel title="Monthly investment" subtitle="Minutes recorded in completed sessions">
          {monthlyRows.length ? (
            <div className="ad-month-list">
              {monthlyRows.map(function(row) {
                return (
                  <div className="ad-month-row" key={row.month}>
                    <span>{row.label}</span>
                    <div className="ad-month-track"><div style={{ width: (row.minutes / maxMonth * 100) + "%" }} /></div>
                    <strong>{formatNumber(row.minutes / 60, 1)}h</strong>
                  </div>
                );
              })}
            </div>
          ) : <EmptyState copy="Monthly totals will build as sessions are completed." />}
        </Panel>
      </div>
      <Panel title="How to read these numbers" subtitle="Useful definitions, not vanity metrics">
        <div className="ad-definition-list">
          <div><strong>Training time</strong><p>Session duration saved when you finish a workout. It includes normal rest periods and transitions; it is not continuous time under tension.</p></div>
          <div><strong>Logged sets</strong><p>Every saved set record in completed sessions. Set count is a measure of training work, not a guarantee that every set was equally stimulative.</p></div>
          <div><strong>Volume load</strong><p>Load × reps can help compare the same exercise over time, but should not be treated as a universal measure of hypertrophy stimulus across different exercises.</p></div>
        </div>
      </Panel>
    </div>
  );
}

function ConsistencyView(props) {
  const today = new Date();
  const todayKey = toLocalDateString(today);
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const weekStartKey = toLocalDateString(monday);
  const cardio = props.cardioSessions || [];
  const cardioThisWeek = cardio.filter(function(item) { return item.date >= weekStartKey && item.date <= todayKey; }).length;
  const activityByDate = {};
  (props.sessions || []).filter(function(item) { return item.status === "completed"; }).forEach(function(item) {
    const key = String(item.date || "").slice(0, 10);
    if (!key) return;
    if (!activityByDate[key]) activityByDate[key] = { lifting: 0, cardio: 0 };
    activityByDate[key].lifting += 1;
  });
  cardio.forEach(function(item) {
    const key = String(item.date || "").slice(0, 10);
    if (!key) return;
    if (!activityByDate[key]) activityByDate[key] = { lifting: 0, cardio: 0 };
    activityByDate[key].cardio += 1;
  });
  const days = Array.from({ length: 14 }, function(_, index) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    date.setDate(date.getDate() - (13 - index));
    const key = toLocalDateString(date);
    return Object.assign({ key: key, label: date.toLocaleDateString(undefined, { weekday: "short", month: "numeric", day: "numeric" }) }, activityByDate[key] || { lifting: 0, cardio: 0 });
  });
  return (
    <div className="ad-view">
      <div className="ad-section-intro">
        <div><span className="ad-eyebrow">BUILD THE HABIT</span><h3>Training consistency</h3></div>
        <div className="ad-muted-note">A combined view of completed lifting and saved cardio sessions.</div>
      </div>
      <div className="ad-panel" style={{ padding: 18, marginBottom: 14 }}>
        <div className="ad-eyebrow">WEEKLY CARDIO TARGET</div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginTop: 6 }}>
          <strong style={{ fontSize: 32 }}>{Math.min(cardioThisWeek, 3)}/3</strong>
          <span className="ad-muted-note">sessions completed this week</span>
        </div>
        <div style={{ height: 7, background: "var(--ad-border, #30343b)", borderRadius: 8, overflow: "hidden", marginTop: 10 }}>
          <div style={{ height: "100%", width: Math.min(100, cardioThisWeek / 3 * 100) + "%", background: "var(--ad-accent, #55bdb2)" }} />
        </div>
        <div className="ad-muted-note" style={{ marginTop: 8 }}>Counts saved cardio sessions from Monday through today. Future days are not counted as missed.</div>
      </div>
      <div className="ad-panel" style={{ padding: 18 }}>
        <div className="ad-panel-heading">Training calendar · last 14 days</div>
        {days.map(function(day) {
          return (
            <div key={day.key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, borderTop: "1px solid var(--ad-border, #30343b)", padding: "9px 0" }}>
              <span>{day.label}</span>
              <div style={{ display: "flex", gap: 6 }}>
                {day.lifting > 0 ? <span style={{ color: "var(--ad-cyan)", border: "1px solid var(--ad-border)", borderRadius: 6, padding: "3px 7px", fontSize: 10 }}>Lifting{day.lifting > 1 ? " ×" + day.lifting : ""}</span> : null}
                {day.cardio > 0 ? <span style={{ color: "var(--ad-lime)", border: "1px solid var(--ad-border)", borderRadius: 6, padding: "3px 7px", fontSize: 10 }}>Cardio{day.cardio > 1 ? " ×" + day.cardio : ""}</span> : null}
                {!day.lifting && !day.cardio ? <span className="ad-muted-note">—</span> : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BodyHealthView(props) {
  const body = props.bodyComp;
  const health = props.healthDaily;
  const latestBody = body.length ? body[body.length - 1] : null;
  const latestHealth = health.length ? health[health.length - 1] : null;
  const latestHealthDate = latestHealth ? latestHealth.date : null;
  const todayAtNoon = new Date(toLocalDateString(new Date()) + "T12:00:00");
  const healthAge = latestHealthDate ? Math.max(0, Math.round((todayAtNoon - parseLocalDate(latestHealthDate)) / 86400000)) : null;
  const bodyAge = latestBody ? Math.max(0, Math.round((todayAtNoon - parseLocalDate(latestBody.date)) / 86400000)) : null;
  const isHealthStale = healthAge != null && healthAge > 14;
  const isBodyStale = bodyAge != null && bodyAge > 14;
  const isStale = isHealthStale || isBodyStale;
  const weightPoints = body.filter(function(item) { return item.weight_lbs != null; }).map(function(item) { return { date: item.date, value: Number(item.weight_lbs) }; });
  const bodyFatPoints = body.filter(function(item) { return item.body_fat_pct != null; }).map(function(item) { return { date: item.date, value: Number(item.body_fat_pct) }; });
  const leanPoints = body.filter(function(item) { return item.lean_mass_lbs != null; }).map(function(item) { return { date: item.date, value: Number(item.lean_mass_lbs) }; });
  const resting = health.filter(function(item) { return item.resting_hr != null; });
  const hrv = health.filter(function(item) { return item.hrv_sdnn != null; });
  const latestRhr = resting.length ? resting[resting.length - 1] : null;
  const latestHrv = hrv.length ? hrv[hrv.length - 1] : null;

  return (
    <div className="ad-view">
      <div className="ad-section-intro">
        <div><span className="ad-eyebrow">BODY COMPOSITION & RECOVERY DATA</span><h3>Beyond the weight room</h3></div>
        <div className="ad-muted-note">{body.length + " body readings · " + health.length + " health days"}</div>
      </div>
      {isStale ? (
        <div className="ad-stale-banner">
          <strong>Historical imported data</strong>
          <span>
            {isBodyStale ? "Body composition last recorded: " + formatDate(latestBody.date) + ". " : ""}
            {isHealthStale ? "Apple Health last imported: " + formatDate(latestHealthDate) + ". " : ""}
            These records are historical, not current body or recovery status.
          </span>
        </div>
      ) : null}
      {latestBody ? (
        <>
          <div className="ad-metric-grid">
            <MetricCard label="Latest recorded weight" value={latestBody.weight_lbs != null ? formatNumber(latestBody.weight_lbs, 1) + " lb" : "—"} detail={formatDate(latestBody.date)} accent="var(--ad-cyan)" />
            <MetricCard label="Body fat" value={latestBody.body_fat_pct != null ? formatNumber(latestBody.body_fat_pct, 1) + "%" : "—"} detail="Scale estimate" accent="var(--ad-amber)" />
            <MetricCard label="Lean mass" value={latestBody.lean_mass_lbs != null ? formatNumber(latestBody.lean_mass_lbs, 1) + " lb" : "—"} detail="Scale estimate" accent="var(--ad-lime)" />
            <MetricCard label="Fat mass" value={latestBody.fat_mass_lbs != null ? formatNumber(latestBody.fat_mass_lbs, 1) + " lb" : "—"} detail="Scale estimate" accent="var(--ad-violet)" />
          </div>
          <div className="ad-content-grid">
            <Panel title="Body-weight trend" subtitle="Recorded scale measurements">
              <LineChart items={weightPoints} color="var(--ad-cyan)" label="Body weight trend" digits={1} />
            </Panel>
            <Panel title="Body composition" subtitle="Scale-estimated readings over time">
              {bodyFatPoints.length > 1 ? <LineChart items={bodyFatPoints} color="var(--ad-amber)" label="Body fat percentage trend" digits={1} /> : <EmptyState copy="More body-fat readings are needed for a trend." />}
              {leanPoints.length > 1 ? <div className="ad-secondary-chart"><div className="ad-chart-heading"><strong>Lean mass</strong><span>Scale estimate</span></div><LineChart items={leanPoints} color="var(--ad-lime)" label="Lean mass trend" digits={1} /></div> : null}
            </Panel>
          </div>
        </>
      ) : <EmptyState title="No body-composition readings" copy="Body-composition entries will appear here when they are added to the app." />}

      <Panel title="Health data availability" subtitle="Apple Health records currently stored in the app">
        <div className="ad-health-status">
          <div><span>Latest health record</span><strong>{latestHealthDate ? formatDate(latestHealthDate) : "No data"}</strong></div>
          <div><span>Days since import</span><strong>{healthAge == null ? "—" : formatNumber(healthAge)}</strong></div>
          <div><span>Resting heart rate</span><strong>{latestRhr ? formatNumber(latestRhr.resting_hr, 0) + " bpm" : "—"}</strong></div>
          <div><span>HRV (SDNN)</span><strong>{latestHrv ? formatNumber(latestHrv.hrv_sdnn, 0) + " ms" : "—"}</strong></div>
        </div>
        {isStale ? <div className="ad-footnote">These readings are historical. The dashboard will not label them as today's readiness, recovery, or fitness.</div> : null}
        {!health.length ? <div className="ad-footnote">No Apple Health daily records are currently available.</div> : null}
      </Panel>
    </div>
  );
}

export default function AnalyticsDashboard() {
  const [activeTab, setActiveTab] = useState("overview");
  const [range, setRange] = useState("90d");
  const [rawSessions, setRawSessions] = useState([]);
  const [landmarks, setLandmarks] = useState([]);
  const [bodyComp, setBodyComp] = useState([]);
  const [healthDaily, setHealthDaily] = useState([]);
  const [cardioSessions, setCardioSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  useEffect(function() {
    let active = true;
    async function loadAnalytics() {
      try {
        const results = await Promise.all([
          supabase.from("sessions")
            .select("*, sets(*, exercises(name, muscle_group, cable_ratio))")
            .order("date", { ascending: false })
            .limit(1000),
          supabase.from("volume_landmarks").select("*"),
          supabase.from("body_comp").select("*").order("date", { ascending: true }).limit(1000),
          supabase.from("health_daily").select("*").order("date", { ascending: true }).limit(1500),
          supabase.from("cardio_sessions").select("id, date, duration_seconds, distance_miles, average_incline_pct, created_at").order("date", { ascending: false }).limit(1000)
        ]);
        if (!active) return;
        const sessionResult = results[0];
        const landmarkResult = results[1];
        const bodyResult = results[2];
        const healthResult = results[3];
        const cardioResult = results[4];
        if (sessionResult.error) throw sessionResult.error;
        setRawSessions(sessionResult.data || []);
        setLandmarks(landmarkResult.error ? [] : landmarkResult.data || []);
        setBodyComp(bodyResult.error ? [] : bodyResult.data || []);
        setHealthDaily(healthResult.error ? [] : healthResult.data || []);
        setCardioSessions(cardioResult.error ? [] : cardioResult.data || []);
        const optionalErrors = [landmarkResult.error, bodyResult.error, healthResult.error, cardioResult.error].filter(Boolean);
        if (optionalErrors.length) {
          setLoadError("Some optional analytics sources could not be loaded. Training history is still available.");
        }
      } catch (error) {
        if (!active) return;
        setLoadError(error && error.message ? error.message : "Analytics data could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    loadAnalytics();
    return function() { active = false; };
  }, []);

  const allSessions = useMemo(function() { return enrichSessions(rawSessions); }, [rawSessions]);
  const rangeStart = getRangeStart(range);
  const rangeSessions = useMemo(function() {
    return allSessions.filter(function(session) { return session.date >= rangeStart; });
  }, [allSessions, rangeStart]);
  const exerciseStats = useMemo(function() {
    const map = {};
    getSetsInSessions(rangeSessions).forEach(function(set) {
      if (!map[set.exerciseName]) {
        map[set.exerciseName] = { name: set.exerciseName, muscleGroup: set.muscleGroup || "", sessionsSeen: {}, historyBySession: {}, bestE1rm: 0, heaviestWeight: 0, bestReps: 0, sets: 0, lastDate: set.date };
      }
      const item = map[set.exerciseName];
      item.sets += 1;
      item.sessionsSeen[set.sessionId] = true;
      item.lastDate = item.lastDate < set.date ? set.date : item.lastDate;
      item.heaviestWeight = Math.max(item.heaviestWeight, set.weight || 0);
      item.bestReps = Math.max(item.bestReps, set.reps || 0);
      const e1rm = getE1rm(set);
      if (e1rm != null) {
        item.bestE1rm = Math.max(item.bestE1rm, e1rm);
        const historyKey = set.sessionId;
        if (!item.historyBySession[historyKey]) {
          item.historyBySession[historyKey] = { date: set.date, bestE1rm: 0 };
        }
        item.historyBySession[historyKey].bestE1rm = Math.max(item.historyBySession[historyKey].bestE1rm, e1rm);
      }
    });
    return Object.keys(map).map(function(name) {
      const item = map[name];
      const history = Object.keys(item.historyBySession).map(function(key) { return item.historyBySession[key]; }).sort(function(a, b) { return a.date.localeCompare(b.date); });
      return {
        name: name,
        sessions: Object.keys(item.sessionsSeen).length,
        sets: item.sets,
        bestE1rm: item.bestE1rm,
        heaviestWeight: item.heaviestWeight,
        bestReps: item.bestReps,
        lastDate: item.lastDate,
        latestE1rm: history.length ? history[history.length - 1].bestE1rm : null,
        history: history
      };
    }).sort(function(a, b) {
      if (b.sessions !== a.sessions) return b.sessions - a.sessions;
      return b.sets - a.sets;
    });
  }, [rangeSessions]);

  const eraExerciseStats = useMemo(function() {
    const map = {};
    getSetsInSessions(rangeSessions).forEach(function(set) {
      const era = set.date < "2026-04-06" ? "Force USA Era" : "RP Era";
      const key = set.exerciseName + "::" + era;
      if (!map[key]) map[key] = { key: key, name: set.exerciseName, muscleGroup: set.muscleGroup || "", era: era, sessionsSeen: {}, historyBySession: {}, bestE1rm: 0, heaviestEffectiveLoad: 0, bestReps: 0, sets: 0, lastDate: set.date };
      const item = map[key];
      item.sets += 1;
      item.sessionsSeen[set.sessionId] = true;
      item.lastDate = item.lastDate < set.date ? set.date : item.lastDate;
      item.heaviestEffectiveLoad = Math.max(item.heaviestEffectiveLoad, set.effectiveLoad || 0);
      item.bestReps = Math.max(item.bestReps, set.reps || 0);
      const e1rm = getE1rm(set);
      if (e1rm != null) {
        item.bestE1rm = Math.max(item.bestE1rm, e1rm);
        if (!item.historyBySession[set.sessionId]) item.historyBySession[set.sessionId] = { date: set.date, bestE1rm: 0 };
        item.historyBySession[set.sessionId].bestE1rm = Math.max(item.historyBySession[set.sessionId].bestE1rm, e1rm);
      }
    });
    return Object.keys(map).map(function(key) {
      const item = map[key];
      const history = Object.keys(item.historyBySession).map(function(id) { return item.historyBySession[id]; }).sort(function(a, b) { return a.date.localeCompare(b.date); });
      return Object.assign({}, item, { sessions: Object.keys(item.sessionsSeen).length, history: history, latestE1rm: history.length ? history[history.length - 1].bestE1rm : null });
    }).sort(function(a, b) { return b.sessions - a.sessions || b.sets - a.sets; });
  }, [rangeSessions]);

  const allTimeSummary = useMemo(function() {
    const totalMinutes = allSessions.reduce(function(total, session) { return total + (session.durationMinutes || 0); }, 0);
    const allSets = getSetsInSessions(allSessions);
    const totalReps = allSessions.reduce(function(total, session) { return total + session.reps; }, 0);
    const durationCount = allSessions.filter(function(session) { return session.durationMinutes != null; }).length;
    return {
      sessions: allSessions.length,
      sets: allSets.length,
      reps: totalReps,
      minutes: totalMinutes,
      durationCount: durationCount,
      firstDate: allSessions.length ? allSessions[0].date : null,
      lastDate: allSessions.length ? allSessions[allSessions.length - 1].date : null
    };
  }, [allSessions]);

  return (
    <div className="analytics-dashboard">
      <div className="ad-topline">
        <div>
          <div className="ad-brand-kicker">TRAINING HUB <span> / </span> ANALYTICS</div>
          <h1>Performance lab</h1>
          <p>Measure the work. Understand the trend. Keep building.</p>
        </div>
        <div className="ad-refresh-mark"><span className={loading ? "is-loading" : ""} />{loading ? "Syncing" : "Records loaded"}</div>
      </div>

      <div className="ad-toolbar">
        <div className="ad-tabs" role="tablist" aria-label="Analytics sections">
          {TABS.map(function(tab) {
            return (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={activeTab === tab.id ? "is-active" : ""}
                key={tab.id}
                onClick={function() { setActiveTab(tab.id); }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="ad-range-wrap">
          <div className="ad-range" aria-label="Date range">
            {RANGE_OPTIONS.map(function(option) {
              return (
                <button
                  type="button"
                  className={range === option.id ? "is-active" : ""}
                  key={option.id}
                  onClick={function() { setRange(option.id); }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <div className="ad-range-caption">Range applies to Overview &amp; Strength and the Volume weekly chart. Muscle totals use a rolling 28 days; RIR coverage and average are all-time; Longevity is all-time; Body &amp; Health shows all imported records.</div>
        </div>
      </div>

      {loadError ? <div className="ad-error-banner">{loadError}</div> : null}
      {loading ? (
        <div className="ad-loading"><span /><strong>Loading your training history</strong><p>Reading completed sessions and saved metrics.</p></div>
      ) : (
        <>
          {activeTab === "overview" ? <OverviewView sessions={rangeSessions} allSessions={allSessions} landmarks={landmarks} exerciseStats={exerciseStats} range={range} onNavigate={setActiveTab} /> : null}
          {activeTab === "strength" ? <StrengthView eraExerciseStats={eraExerciseStats} /> : null}
          {activeTab === "volume" ? <VolumeView allSessions={allSessions} rangeSessions={rangeSessions} landmarks={landmarks} /> : null}
          {activeTab === "longevity" ? <LongevityView allSessions={allSessions} summary={allTimeSummary} /> : null}
          {activeTab === "body" ? <BodyHealthView bodyComp={bodyComp} healthDaily={healthDaily} /> : null}
          {activeTab === "consistency" ? <ConsistencyView sessions={rawSessions} cardioSessions={cardioSessions} /> : null}
        </>
      )}
      <div className="ad-data-foot">
        <span>READ-ONLY ANALYTICS</span>
        <span>{allTimeSummary.sessions ? allTimeSummary.sessions + " completed sessions in history" : "No completed training history"}</span>
      </div>
    </div>
  );
}
