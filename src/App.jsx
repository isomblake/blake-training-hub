import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { supabase } from "./supabaseClient";
import AnalyticsDashboard from "./AnalyticsDashboard";

 // Preview deployments share production Supabase credentials. Keep preview sessions
 // read-only: do not run migrations, create workout sessions, or refresh push records.
const IS_VERCEL_PREVIEW = typeof window !== "undefined" &&
  window.location.hostname.endsWith("-isomblake-7056s-projects.vercel.app") &&
  window.location.hostname !== "blake-training-hub.vercel.app";
const { getNextHistorySetNumber, getWorkoutSessionKey, isSessionFinishing, getSetSaveKey, getResumableSessions, selectBestWorkoutSession, getStartupRecoverySelection, finishSessionAfterSetSaves } = require("./workoutSessionIntegrity.js");

// === SOUND SYSTEM ===
// iOS issue: AudioContext gets suspended when screen locks or app backgrounds.
// `resume()` only works inside a user gesture, so timer callbacks can't unsuspend.
// Solution: when sound is enabled, run a silent oscillator continuously to keep
// the context alive. This is the standard web audio trick for mobile.
// AudioContext oscillators mix with Spotify (don't take over the audio session).

let _ctx = null;
let _soundEnabled = false;
let _silentNode = null;
let _silentGain = null;

function _ensureCtx() {
  if (_ctx && _ctx.state !== 'closed') {
    if (_ctx.state === 'suspended') _ctx.resume().catch(() => {});
    return _ctx;
  }
  _ctx = new (window.AudioContext || window.webkitAudioContext)();
  return _ctx;
}

// Start a silent oscillator to keep AudioContext alive (prevents iOS suspension)
function _startKeepAlive() {
  try {
    if (_silentNode) return;
    const ctx = _ensureCtx();
    _silentNode = ctx.createOscillator();
    _silentGain = ctx.createGain();
    _silentGain.gain.value = 0.0001; // effectively silent but not zero
    _silentNode.frequency.value = 1;
    _silentNode.connect(_silentGain);
    _silentGain.connect(ctx.destination);
    _silentNode.start();
  } catch(e) {}
}

// Track background state to prevent stale sound playback
let _appBackgrounded = false;
let _soundSuppressUntil = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      _appBackgrounded = true;
    } else {
      // Suppress sounds for 500ms after returning to prevent queued playback
      _soundSuppressUntil = Date.now() + 2000;
      _appBackgrounded = false;
      if (_ctx && _soundEnabled) _ctx.resume().catch(() => {});
    }
  });
}

function _stopKeepAlive() {
  try {
    if (_silentNode) {
      _silentNode.stop();
      _silentNode.disconnect();
      _silentGain.disconnect();
      _silentNode = null;
      _silentGain = null;
    }
  } catch(e) {}
}

function enableSound() {
  try {
    const ctx = _ensureCtx();
    ctx.resume().then(() => {
      _startKeepAlive();
      // Play confirmation tone
      _playOsc(660, 0.15, 0.4);
      setTimeout(() => _playOsc(880, 0.15, 0.4), 160);
    }).catch(() => {});
  } catch(e) {}
  requestNotifPermission();
  _soundEnabled = true;
  return true;
}

function disableSound() {
  _soundEnabled = false;
  _stopKeepAlive();
  return false;
}

// === PUSH NOTIFICATION SYSTEM ===
// Uses service worker + Supabase Edge Function for true background notifications
const VAPID_PUBLIC_KEY = "BJWYcIo0sRyX_IJ-ydcbh1_mq-U0STuQvqWUvQFE45c_y0Jxg--291FakMSA28oyP_nGsglvZu_2pODypQo-uxU";

// Auto-register service worker on page load so it's ready for push
let _swRegistration = null;
if (!IS_VERCEL_PREVIEW && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then(reg => {
        console.log("PUSH: SW auto-registered on load");
        _swRegistration = reg;
        return navigator.serviceWorker.ready;
      })
      .then(reg => {
        _swRegistration = reg;
        console.log("PUSH: SW ready on load");
        // If permission is already granted, refresh the subscription on every launch —
        // iOS silently kills endpoints (esp. after PWA updates) and a stale sub delivers nothing.
        if (("Notification" in window) && Notification.permission === "granted") {
          return subscribeToPush(reg);
        }
        // No permission yet — just read whatever exists
        return reg.pushManager.getSubscription().then(sub => {
          if (sub) {
            _pushSubscription = sub.toJSON();
            console.log("PUSH: existing subscription found on load");
          }
        });
      })
      .catch(e => console.error("PUSH: SW auto-register failed:", e));
  });
}
let _pushSubscription = null;
let _notifPermission = false;

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  return Uint8Array.from([...rawData].map(c => c.charCodeAt(0)));
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) { console.log("PUSH: serviceWorker not supported"); return null; }
  try {
    // Use cached registration if available, otherwise register fresh
    if (_swRegistration) {
      console.log("PUSH: using cached SW registration");
      return _swRegistration;
    }
    console.log("PUSH: registering service worker...");
    const reg = await navigator.serviceWorker.register("/sw.js");
    console.log("PUSH: waiting for SW ready...");
    await navigator.serviceWorker.ready;
    _swRegistration = reg;
    console.log("PUSH: SW ready");
    return reg;
  } catch (e) {
    console.error("PUSH: SW registration failed:", e);
    return null;
  }
}

async function subscribeToPush(reg) {
  if (!reg) { console.log("PUSH: no registration, skipping subscribe"); return null; }
  try {
    console.log("PUSH: checking existing subscription...");
    let sub = await reg.pushManager.getSubscription();
    // An existing subscription can be silently dead (iOS rotates endpoints, pushes get 410).
    // Drop it and subscribe fresh so we always hold a live endpoint.
    if (sub) {
      try {
        await sub.unsubscribe();
        sub = null;
        console.log("PUSH: dropped possibly-stale subscription, resubscribing fresh");
      } catch (e) {
        console.log("PUSH: unsubscribe failed, keeping existing sub");
      }
    }
    if (!sub) {
      console.log("PUSH: subscribing...");
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
      console.log("PUSH: subscribed!", sub);
    }
    _pushSubscription = sub.toJSON();
    console.log("PUSH: subscription JSON:", JSON.stringify(_pushSubscription).substring(0, 100));
    // Save subscription to Supabase
    console.log("PUSH: saving to Supabase...");
    const { error: pushError } = await supabase.from("push_subscriptions").upsert({
      endpoint: _pushSubscription.endpoint,
      p256dh: _pushSubscription.keys.p256dh,
      auth: _pushSubscription.keys.auth,
    }, { onConflict: "endpoint" });
    if (pushError) console.error("PUSH: save error:", pushError);
    else console.log("PUSH: saved successfully");
    return _pushSubscription;
  } catch (e) {
    console.error("Push subscribe failed:", e);
    return null;
  }
}

async function requestNotifPermission() {
  if (IS_VERCEL_PREVIEW) return false;
  console.log("PUSH: requestNotifPermission called");
  if (!("Notification" in window)) { console.log("PUSH: Notification API not available"); return false; }
  if (Notification.permission === "granted") {
    _notifPermission = true;
    const reg = await registerServiceWorker();
    await subscribeToPush(reg);
    return true;
  }
  if (Notification.permission === "denied") return false;
  const result = await Notification.requestPermission();
  _notifPermission = result === "granted";
  if (_notifPermission) {
    const reg = await registerServiceWorker();
    await subscribeToPush(reg);
  }
  return _notifPermission;
}

// Send push via Supabase Edge Function (server-side delay, works in background)
async function sendPushViaServer(delaySec, title, body, tag, timerId) {
  if (!_pushSubscription) { console.log("PUSH: no subscription, skipping push for", tag); return; }
  console.log("PUSH: sending to edge function, delay:", delaySec, "tag:", tag);
  try {
    const supabaseUrl = process.env.REACT_APP_SUPABASE_URL;
    const supabaseKey = process.env.REACT_APP_SUPABASE_ANON_KEY;
    // keepalive lets the request complete even as iOS suspends the backgrounded PWA
    fetch(`${supabaseUrl}/functions/v1/send-push`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${supabaseKey}` },
      body: JSON.stringify({ subscription: _pushSubscription, title, body, delay_seconds: delaySec, tag }),
      keepalive: true,
    }).catch(() => {});
  } catch (e) { console.error("Push schedule error:", e); }
}

// Schedule push notifications — only sent to server when app is backgrounded
// When app is in foreground, in-app sounds handle alerts
let _currentTimerId = null;
let _visibilityHandler = null;

function scheduleTimerNotification(seconds, exName) {
  if (!_pushSubscription) { console.log("PUSH: no subscription"); return null; }

  // Generate a unique timer ID for cancellation
  _currentTimerId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const timerId = _currentTimerId;
  const timerStartedAt = Date.now();

  // Clean up any previous listener
  if (_visibilityHandler) {
    document.removeEventListener('visibilitychange', _visibilityHandler);
  }

  _visibilityHandler = () => {
    if (document.visibilityState === 'hidden' && timerId === _currentTimerId) {
      // App just went to background — calculate remaining time and schedule pushes
      const elapsed = Math.floor((Date.now() - timerStartedAt) / 1000);
      const remaining = Math.max(0, seconds - elapsed);
      console.log("PUSH: app backgrounded, remaining:", remaining, "seconds");

      if (remaining > 10) {
        sendPushViaServer(remaining - 10, "⏱ 10 seconds left", exName + " — get ready", "rest-warning", timerId);
      }
      if (remaining > 0) {
        sendPushViaServer(remaining, "✅ Rest Complete", exName + " — time for next set", "rest-done", timerId);
      }
    }
  };

  document.addEventListener('visibilitychange', _visibilityHandler);
  console.log("PUSH: timer scheduled, id:", timerId);
  return timerId;
}

function cancelTimerNotification(timerId) {
  console.log("PUSH: cancelling timer", timerId);
  // Clear the visibility listener so backgrounding won't schedule pushes
  if (_visibilityHandler) {
    document.removeEventListener('visibilitychange', _visibilityHandler);
    _visibilityHandler = null;
  }
  // Invalidate the timer ID so any in-flight Edge Functions check and skip
  _currentTimerId = null;
}

function _playOsc(freq, dur, vol) {
  try {
    const ctx = _ensureCtx();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  } catch(e) {}
}

function playWarningSound() {
  if (Date.now() < _soundSuppressUntil) return;
  if (_soundEnabled) {
    // Double high ding — louder and repeated so it cuts through
    _playOsc(880, 0.35, 0.9);
    setTimeout(() => { _playOsc(880, 0.35, 0.9); }, 350);
  }
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}

function playRestBeep() {
  if (Date.now() < _soundSuppressUntil) return;
  if (_soundEnabled) {
    // Ascending three-note chime: C5, E5, G5
    _playOsc(523, 0.3, 0.7);
    setTimeout(() => { _playOsc(659, 0.3, 0.7); }, 200);
    setTimeout(() => { _playOsc(784, 0.35, 0.8); }, 400);
  }
  if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 300]);
}


// ============================================================
// DATABASE HELPERS
// ============================================================
const db = {
  // Create or find a session for today's routine
  async getOrCreateSession(date, routineKey, weekNum, rir) {
    // Extract routine suffix (Upper A, Lower B, etc.) from key for flexible matching
    // routineKey looks like "Meso 0-W1D1-Upper A" or legacy "W1-Upper A"
    const routineMatch = routineKey.match(/(Upper [AB]|Lower [AB])/);
    const routineSuffix = routineMatch ? routineMatch[1] : routineKey;

    // Look across today AND yesterday (UTC drift safety) for matching sessions
    const yest = new Date(date + 'T12:00:00');
    yest.setDate(yest.getDate() - 1);
    const yestStr = `${yest.getFullYear()}-${String(yest.getMonth()+1).padStart(2,'0')}-${String(yest.getDate()).padStart(2,'0')}`;

    // Find ALL matching sessions across today + yesterday for this routine + week
    // Search both new format (Meso 0-W1D1-Upper A) and legacy (W1-Upper A)
    const mesoTag = routineKey.match(/^(Meso \d+)/)?.[1];
    let candidateQuery = supabase
      .from('sessions')
      .select('*, sets(id, created_at)')
      .eq('status', 'in_progress')
      .eq('week_number', weekNum)
      .ilike('notes', `%${routineSuffix}%`);
    if (mesoTag) candidateQuery = candidateQuery.ilike('notes', `${mesoTag}%`);
    const { data: candidates, error: candidateError } = await candidateQuery;
    if (candidateError) throw candidateError;

    const best = candidates && candidates.length > 0
      ? selectBestWorkoutSession(candidates, date)
      : null;

    // A newer empty in-progress shell must never hide a completed historical workout.
    // Prefer an in-progress session only when it actually contains saved sets.
    if (best && Array.isArray(best.sets) && best.sets.length > 0) {
      if (!(best.notes || '').includes('Meso')) {
        const { error: upgradeError } = await supabase.from('sessions').update({ notes: routineKey }).eq('id', best.id);
        if (upgradeError) throw upgradeError;
      }
      delete best.sets;
      return best;
    }

    // Look for the completed historical record before reusing an empty session shell.
    let completedQuery = supabase
      .from('sessions')
      .select('*')
      .eq('status', 'completed')
      .eq('week_number', weekNum)
      .ilike('notes', `%${routineSuffix}%`)
      .order('created_at', { ascending: false })
      .limit(10);
    if (mesoTag) completedQuery = completedQuery.ilike('notes', `${mesoTag}%`);
    const { data: completedSessions, error: completedError } = await completedQuery;
    if (completedError) throw completedError;
    if (completedSessions && completedSessions.length > 0) return completedSessions[0];

    // If no completed record exists, reuse the empty in-progress shell rather than
    // creating duplicates. Create a new row only when neither kind exists.
    if (best) {
      delete best.sets;
      return best;
    }

    // Create new session only when no unfinished or completed record exists
    const { data, error } = await supabase
      .from('sessions')
      .insert({
        date,
        week_number: weekNum,
        rir,
        status: 'in_progress',
        notes: routineKey
      })
      .select()
      .single();
    
    if (error) throw error;
    if (!data) throw new Error('Session creation returned no saved row');
    return data;
  },

  // Explicitly create a fresh editable session when the user starts training
  // from a completed historical workout. Historical records remain untouched.
  async createWorkoutSession(date, routineKey, weekNum, rir) {
    const { data, error } = await supabase
      .from('sessions')
      .insert({ date, week_number: weekNum, rir, status: 'in_progress', notes: routineKey })
      .select()
      .single();
    if (error) throw error;
    if (!data) throw new Error('Session creation returned no saved row');
    return data;
  },

  // Log a set to the database
  async logSet(sessionId, exerciseName, setNumber, reps, weight, band, rir, muscles) {
    // Find exercise, auto-creating if missing so new meso exercises are never lost
    const { data: ex, error: exerciseLookupError } = await supabase
      .from('exercises')
      .select('id')
      .eq('name', exerciseName)
      .maybeSingle();
    if (exerciseLookupError) throw exerciseLookupError;

    let exercise = ex;
    if (!exercise) {
      const cableRatio = /^Cable /i.test(exerciseName) ? 2 : 1;
      const muscleGroup = muscles ? muscles.split(/\s*[·,]\s*/)[0].trim() : null;
      const { data: created, error: exerciseCreateError } = await supabase
        .from('exercises')
        .insert({ name: exerciseName, cable_ratio: cableRatio, muscle_group: muscleGroup })
        .select('id')
        .single();
      if (exerciseCreateError) throw exerciseCreateError;
      if (!created) throw new Error('Exercise insert returned no saved row');
      exercise = created;
    }

    const parts = [];
    if (band && band !== 'None') parts.push(`band:${band}`);
    if (rir != null) parts.push(`rir:${rir}`);
    const notes = parts.length > 0 ? parts.join('|') : null;

    // Upsert the set (update if exists, insert if not)
    const { data: existingSets, error: existingSetsError } = await supabase
      .from('sets')
      .select('id')
      .eq('session_id', sessionId)
      .eq('exercise_id', exercise.id)
      .eq('set_number', setNumber);
    if (existingSetsError) throw existingSetsError;

    if (existingSets && existingSets.length > 0) {
      const { data, error } = await supabase
        .from('sets')
        .update({ reps, weight, notes })
        .eq('id', existingSets[0].id)
        .select()
        .single();
      if (error) {
        console.error('Set update error:', error);
        throw error;
      }
      if (!data) throw new Error('Set update returned no saved row');
      return data;
    } else {
      const { data, error } = await supabase
        .from('sets')
        .insert({
          session_id: sessionId,
          exercise_id: exercise.id,
          set_number: setNumber,
          reps,
          weight,
          notes
        })
        .select()
        .single();
      if (error) {
        console.error('Set insert error:', error);
        throw error;
      }
      if (!data) throw new Error('Set insert returned no saved row');
      return data;
    }
  },

  // Delete a set and surface failures so session completion cannot hide them.
  async deleteSet(sessionId, exerciseName, setNumber) {
    const { data: ex, error: exerciseError } = await supabase
      .from('exercises')
      .select('id')
      .eq('name', exerciseName)
      .single();
    if (exerciseError) throw exerciseError;
    if (!ex) throw new Error(`Exercise not found while deleting set: ${exerciseName}`);

    const { data: deletedSet, error } = await supabase
      .from('sets')
      .delete()
      .eq('session_id', sessionId)
      .eq('exercise_id', ex.id)
      .eq('set_number', setNumber)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!deletedSet) throw new Error('Set deletion returned no deleted row');
    return deletedSet;
  },

  // Load all sets for a session
  async loadSession(sessionId) {
    const { data, error } = await supabase
      .from('sets')
      .select('*, exercises(name)')
      .eq('session_id', sessionId);
    
    if (error) {
      console.error('Load session error:', error);
      throw error;
    }

    // Convert to the allSets format: { "sessionKey|ExerciseName": { 1: {reps, wt}, 2: {reps, wt} } }
    const result = {};
    (data || []).forEach(s => {
      const exName = s.exercises?.name;
      if (!exName) return;
      // We'll use a placeholder key that gets resolved in the component
      if (!result[exName]) result[exName] = {};
      const setData = { reps: s.reps, wt: s.weight };
      if (s.notes) {
        s.notes.split('|').forEach(part => {
          if (part.startsWith('band:')) setData.band = part.slice(5);
          else if (part.startsWith('rir:')) setData.rir = parseInt(part.slice(4));
        });
      }
      result[exName][s.set_number] = setData;
    });
    return result;
  },

  // Count completed workout days for one mesocycle/week using saved session records.
  async getCompletedWorkoutDays(mesoShortName, weekNumber) {
    const prefix = `${mesoShortName}-W${weekNumber}D`;
    const { data, error } = await supabase
      .from('sessions')
      .select('notes')
      .eq('status', 'completed')
      .ilike('notes', `${prefix}%`)
      .limit(100);
    if (error) throw error;
    const days = new Set();
    (data || []).forEach(session => {
      const day = String(session.notes || '').slice(prefix.length, prefix.length + 1);
      if (/^[1-4]$/.test(day)) days.add(day);
    });
    return days.size;
  },

  // Get recent sessions for history
  async getRecentSessions(limit = 200) {
    const { data, error } = await supabase
      .from('sessions')
      .select('*, sets(*, exercises(name, muscles, muscle_group, cable_ratio))')
      .order('date', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  },

  // Fetch active sessions independently of history date ordering. An old session
  // date must not hide a workout that has recent set activity.
  async getInProgressSessions(mesoShortName) {
    const { data, error } = await supabase
      .from('sessions')
      .select('*, sets(id, created_at)')
      .eq('status', 'in_progress')
      .ilike('notes', `%${mesoShortName}%`)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return data || [];
  },

  // Finish a session — mark as completed with duration
  async finishSession(sessionId, durationMinutes, completedDate) {
    const { data, error } = await supabase
      .from('sessions')
      .update({ status: 'completed', duration_minutes: durationMinutes, date: completedDate })
      .eq('id', sessionId)
      .select()
      .single();
    if (error) throw error;
    if (!data) throw new Error('Finishing session returned no saved row');
    return data;
  },

  // Delete a session and all its sets
  async deleteSession(sessionId) {
    // The sets.session_id foreign key cascades on session deletion. Use one
    // database statement so the session and its sets are deleted atomically.
    const { data: deletedSession, error } = await supabase
      .from('sessions')
      .delete()
      .eq('id', sessionId)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!deletedSession) throw new Error('Session deletion returned no deleted row');
    return true;
  },

  // Update an individual set by ID
  async updateSetById(setId, updates) {
    const { data, error } = await supabase
      .from('sets')
      .update(updates)
      .eq('id', setId)
      .select()
      .single();
    if (error) throw error;
    if (!data) throw new Error('Set update returned no saved row');
    return data;
  },

  // Delete an individual set by ID
  async deleteSetById(setId) {
    const { data, error } = await supabase.from('sets').delete().eq('id', setId).select('id').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Set deletion returned no deleted row');
    return data;
  },

  // Update session details (duration, notes, etc.)
  async updateSession(sessionId, updates) {
    const { data, error } = await supabase
      .from('sessions')
      .update(updates)
      .eq('id', sessionId)
      .select()
      .single();
    if (error) throw error;
    if (!data) throw new Error('Session update returned no saved row');
    return data;
  },

  // Get volume data for a week
  async getWeeklyVolume(startDate, endDate) {
    const { data } = await supabase
      .from('sessions')
      .select('*, sets(*, exercises(name, muscle_group))')
      .gte('date', startDate)
      .lte('date', endDate);
    
    // Aggregate by muscle group
    const volume = {};
    (data || []).forEach(session => {
      (session.sets || []).forEach(s => {
        const mg = s.exercises?.muscle_group;
        if (!mg) return;
        if (!volume[mg]) volume[mg] = { sets: 0, reps: 0, volume: 0 };
        volume[mg].sets += 1;
        volume[mg].reps += s.reps;
        volume[mg].volume += s.reps * s.weight;
      });
    });
    return volume;
  },

  // Get volume landmarks
  async getVolumeLandmarks() {
    const { data } = await supabase
      .from('volume_landmarks')
      .select('*');
    return data || [];
  },

  // Log body comp
  async logBodyComp(entry) {
    const { data, error } = await supabase
      .from('body_comp')
      .insert(entry)
      .select()
      .single();
    if (error) console.error('Body comp error:', error);
    return data;
  },

  // Get body comp history
  async getBodyCompHistory(limit = 30) {
    const { data } = await supabase
      .from('body_comp')
      .select('*')
      .order('date', { ascending: false })
      .limit(limit);
    return data || [];
  },

  // Get last session's data for an exercise (for auto-progression)
  async getLastSessionForExercise(exerciseName, beforeDate, mesoPrefix) {
    const { data: ex } = await supabase
      .from('exercises')
      .select('id')
      .eq('name', exerciseName)
      .single();
    if (!ex) return null;

    // Get recent sessions that have this exercise, before today
    // Issue #7: Filter by meso so old program data doesn't bleed in
    let { data: sessions } = await supabase
      .from('sessions')
      .select('id, date, week_number, notes, rir')
      .lt('date', beforeDate || '9999-12-31')
      .order('date', { ascending: false })
      .limit(10);
    if (mesoPrefix) { sessions = (sessions||[]).filter(s => s.notes && s.notes.startsWith(mesoPrefix)); }

    if (!sessions || sessions.length === 0) return null;

    // For each recent session, check if it has sets for this exercise
    for (const session of sessions) {
      const { data: sets } = await supabase
        .from('sets')
        .select('reps, weight, set_number, notes')
        .eq('session_id', session.id)
        .eq('exercise_id', ex.id);

      if (sets && sets.length > 0) {
        const parsedSets = (sets || []).map(set => {
          let rir = null;
          if (set.notes) {
            set.notes.split('|').forEach(part => {
              if (part.startsWith('rir:')) {
                const parsedRir = Number.parseInt(part.slice(4), 10);
                rir = Number.isFinite(parsedRir) && parsedRir >= 0 && parsedRir <= 4 ? parsedRir : null;
              }
            });
          }
          return { ...set, rir };
        }).sort((a, b) => Number(a.set_number) - Number(b.set_number));
        const finalSet = parsedSets[parsedSets.length - 1];
        return { date: session.date, weekNumber: session.week_number, rir: session.rir, sets: parsedSets, actualRir: finalSet?.rir ?? null };
      }
    }
    return null;
  },

  // Get exercise progression (weight over time for a specific exercise)
  async getExerciseProgression(exerciseName) {
    const { data: ex } = await supabase
      .from('exercises')
      .select('id')
      .eq('name', exerciseName)
      .single();
    
    if (!ex) return [];

    const { data } = await supabase
      .from('sets')
      .select('reps, weight, set_number, created_at, sessions(date, week_number)')
      .eq('exercise_id', ex.id)
      .order('created_at', { ascending: true });
    
    return data || [];
  },

  async getAllSets() {
    const { data } = await supabase.from('sets').select('*').order('created_at', { ascending: true });
    return data || [];
  },

  async getAllSessions() {
    const { data } = await supabase.from('sessions').select('*').order('date', { ascending: true });
    return data || [];
  },

  async getAllExercises() {
    const { data } = await supabase.from('exercises').select('*').order('name', { ascending: true });
    return data || [];
  },

  async getAllMesocycles() {
    const { data } = await supabase.from('mesocycles').select('*').order('start_date', { ascending: true });
    return data || [];
  },

  async getHealthDaily(limit = 400) {
    const { data, error } = await supabase.from('health_daily').select('*').order('date', { ascending: true }).limit(limit);
    if (error) throw error;
    return data || [];
  }
};

const C = {
  bg: "#06060b", card: "#0d0d15", c2: "#141420", bdr: "#1c1c2e",
  txt: "#e8e8f0", mut: "#6b6b80", grn: "#00e5a0", red: "#ff5c5c",
  gld: "#ffd166", blu: "#4ea8ff", pur: "#a78bfa", org: "#ff8c42", teal: "#00f2ea"
};

// Weight progression per week by equipment type:
// Smith (bar-loaded, 2.5 per side = 5 lb min jump): +0, +5, +5, +10, +10
// Cable compound (stack, 2.5 lb pin): +0, +2.5, +5, +7.5, +10
// Cable isolation (stack, slower): +0, +0, +2.5, +2.5, +5
const WEEKS = [
  { rir: "4 RIR", note: "Technique focus · moderate effort", smith: 0, cable: 0, iso: 0, deload: false },
  { rir: "3 RIR", note: "Effort up · weight up where possible", smith: 5, cable: 2.5, iso: 0, deload: false },
  { rir: "2 RIR", note: "Getting harder · hold reps stable", smith: 5, cable: 5, iso: 2.5, deload: false },
  { rir: "2 RIR", note: "Sustained effort · stay consistent", smith: 10, cable: 7.5, iso: 2.5, deload: false },
  { rir: "0-1 RIR", note: "PEAK · push near failure · max volume", smith: 10, cable: 10, iso: 5, deload: false },
  { rir: "4+ RIR", note: "DELOAD · 50% weight · 50% sets · recover", smith: 0, cable: 0, iso: 0, deload: true },
];

// Determine exercise category from name for weight progression
function getExCategory(name, rest) {
  const isSmith = name.toLowerCase().startsWith("smith");
  const isCompound = rest >= 120;
  if (isSmith) return "smith";
  if (isCompound) return "cable"; // cable or landmine compound
  return "iso"; // cable/landmine isolation
}

// Equipment-specific load increments. Barbells and Smith machines use 5-lb
// total jumps; dumbbells use available rack increments; cable stacks may use 2.5.
function getExerciseLoadStep(ex) {
  const name = String(ex?.name || "");
  if (name === "DB Lateral Raise") return 2.5;
  if (name.toLowerCase().startsWith("smith") ||
      name.startsWith("DB ") ||
      name.toLowerCase().startsWith("barbell ")) return 5;
  return 2.5;
}

function parseRirTarget(rir) {
  const values = (String(rir ?? "").match(/\d+(?:\.\d+)?/g) || []).map(Number);
  if (!values.length) return null;
  if (String(rir).includes("+")) return values[0];
  return values.length > 1 ? (values[0] + values[1]) / 2 : values[0];
}

function getRepRangeBounds(repRange) {
  const values = String(repRange ?? "").split("-").map(v => Number(v.trim()));
  if (!values.length || !Number.isFinite(values[0])) return [1, 30];
  const min = values[0];
  const max = Number.isFinite(values[1]) ? values[1] : min;
  return [Math.min(min, max), Math.max(min, max)];
}

function getMeso5TargetReps(ex) {
  const [min, max] = getRepRangeBounds(ex.reps);
  const configured = Number(ex.targetReps);
  const target = Number.isFinite(configured) && configured > 0
    ? configured
    : Math.round((min + max) / 2);
  return Math.max(min, Math.min(max, Math.round(target)));
}

const MESO5_REP_STEPS = [8, 10, 12, 15, 16, 18, 20];

function getMeso5ProgrammedWeight(ex, targetWeek, minStep) {
  if (ex.wt == null || !Number.isFinite(Number(ex.wt))) return null;
  const step = Number(minStep) > 0 ? Number(minStep) : 2.5;
  const cfg = MESO5_WEEKS[Math.max(0, Math.min(MESO5_WEEKS.length - 1, (Number(targetWeek) || 1) - 1))];
  const category = getExCategory(ex.name, ex.rest);
  const plannedAdd = cfg && !cfg.deload ? (Number(cfg[category]) || 0) : 0;
  return Math.max(0, Math.round((Number(ex.wt) + plannedAdd) / step) * step);
}

function getMeso5LoadRecommendation(ex, perf, targetWeek, currentRirLabel, minStep, fallbackWt) {
  const step = Number(minStep) > 0 ? Number(minStep) : 2.5;
  const fallback = fallbackWt ?? getMeso5ProgrammedWeight(ex, targetWeek, step) ?? ex.wt ?? null;
  if (fallback == null || !Number.isFinite(Number(fallback))) {
    return { weight: null, targetReps: getMeso5TargetReps(ex), note: null };
  }

  const defaultWt = Math.max(0, Math.round(Number(fallback) / step) * step);
  const defaultTargetReps = getMeso5TargetReps(ex);
  if (!perf || (perf.avgWt == null && !Array.isArray(perf.history))) {
    return { weight: defaultWt, targetReps: defaultTargetReps, note: null };
  }

  // Normalize legacy single-record entries and keep only valid completed weeks.
  const rawHistory = Array.isArray(perf.history) && perf.history.length ? perf.history : [perf];
  const history = rawHistory
    .filter(item => item && Number(item.weekNumber) > 0 && Number(item.weekNumber) < Number(targetWeek))
    .slice()
    .sort((a, b) => (Number(a.weekNumber) - Number(b.weekNumber)) ||
      String(a.sessionKey || "").localeCompare(String(b.sessionKey || "")));
  if (!history.length) return { weight: defaultWt, targetReps: defaultTargetReps, note: null };

  const last = history[history.length - 1];
  if (last.avgWt == null || !Number.isFinite(Number(last.avgWt))) {
    return { weight: defaultWt, targetReps: defaultTargetReps, note: null };
  }

  const lastWeek = Number(last.weekNumber) || 0;
  const lastWt = Math.max(0, Math.round(Number(last.avgWt) / step) * step);
  const bounds = getRepRangeBounds(ex.reps);
  const minReps = bounds[0], maxReps = bounds[1];
  const observedReps = last.avgReps == null || last.avgReps === "" ? NaN : Number(last.avgReps);
  const actualRir = last.avgRir == null ? null : Number(last.avgRir);
  const lastTargetRir = parseRirTarget(last.rir);
  const lastTargetRecorded = Number(last.targetReps);
  const lastTargetReps = Number.isFinite(lastTargetRecorded)
    ? Math.max(minReps, Math.min(maxReps, Math.round(lastTargetRecorded)))
    : defaultTargetReps;

  // Carry the offset from the programmed schedule forward, but cap it at two
  // equipment increments in either direction to avoid runaway recalibration.
  const programmedAtLastWeek = getMeso5ProgrammedWeight(ex, lastWeek, step);
  let correctionSteps = programmedAtLastWeek == null ? 0 :
    Math.round((lastWt - programmedAtLastWeek) / step);
  correctionSteps = Math.max(-2, Math.min(2, correctionSteps));

  // Use two consecutive sessions for ordinary adjustments. A missed minimum
  // or an exceptionally hard session can justify a single-session reduction.
  const prior = history.length > 1 ? history[history.length - 2] : null;
  const priorReps = prior && prior.avgReps != null && prior.avgReps !== "" ? Number(prior.avgReps) : null;
  const priorRir = prior && prior.avgRir != null ? Number(prior.avgRir) : null;
  const priorTargetRir = prior ? parseRirTarget(prior.rir) : null;
  const setReps = Array.isArray(last.setReps) ? last.setReps.map(Number).filter(Number.isFinite) : [];
  // A missed minimum on any completed set matters even when the average clears the floor.
  const belowFloor = (Number.isFinite(observedReps) && observedReps < minReps) || setReps.some(reps => reps < minReps);
  const aboveCeiling = Number.isFinite(observedReps) && observedReps > maxReps;
  const materiallyHard = actualRir != null && lastTargetRir != null && actualRir <= lastTargetRir - 1.5;
  const veryHard = actualRir != null && lastTargetRir != null && actualRir <= lastTargetRir - 2;
  const materiallyEasy = actualRir != null && lastTargetRir != null && actualRir >= lastTargetRir + 1.5;
  const priorHard = !!prior && (
    (Number.isFinite(priorReps) && priorReps < minReps) ||
    (priorRir != null && priorTargetRir != null && priorRir <= priorTargetRir - 1.5)
  );
  const priorEasy = !!prior && (
    (Number.isFinite(priorReps) && priorReps > maxReps) ||
    (priorRir != null && priorTargetRir != null && priorRir >= priorTargetRir + 1.5)
  );

  let adjustment = 0;
  if (belowFloor || (materiallyHard && (priorHard || veryHard))) adjustment = -1;
  else if (aboveCeiling || (materiallyEasy && priorEasy)) adjustment = 1;

  // Knee-sensitive lifts keep their planned progression but never receive
  // an extra performance-driven upward correction.
  if (ex.noAutoLoadIncrease) {
    correctionSteps = Math.min(0, correctionSteps);
    adjustment = Math.min(0, adjustment);
  }
  correctionSteps = Math.max(-2, Math.min(2, correctionSteps + adjustment));

  let weight = Math.max(0, defaultWt + correctionSteps * step);
  let targetReps = Math.min(maxReps, Math.max(defaultTargetReps, lastTargetReps));
  let note = null;

  // If the equipment jump is too large relative to the current working load,
  // build reps first. Use a floor so low-load isolation movements still get
  // a meaningful threshold rather than a near-zero percentage calculation.
  const jump = weight - lastWt;
  const tooLargeJump = jump > Math.max(step, lastWt * 0.05) + 0.001;
  // Require every recorded set to reach the prior target before advancing load.
  // An average can hide an under-target set and advance progression prematurely.
  const repsAtPreviousTarget = setReps.length
    ? setReps.every(reps => reps >= lastTargetReps)
    : Number.isFinite(observedReps) && observedReps >= lastTargetReps;
  const notClearlyHard = actualRir == null || lastTargetRir == null || actualRir >= lastTargetRir - 0.5;
  const nextRepTarget = [8, 10, 12, 15, 16, 18, 20].find(value => value > lastTargetReps && value <= maxReps);

  if (weight > lastWt && (!repsAtPreviousTarget || !notClearlyHard)) {
    weight = lastWt;
    targetReps = Math.min(maxReps, Math.max(defaultTargetReps, lastTargetReps));
    note = "Holding load until the previous rep target is achieved at the planned effort";
  } else if (tooLargeJump && targetReps < maxReps) {
    weight = lastWt;
    if (repsAtPreviousTarget && notClearlyHard && nextRepTarget != null) {
      targetReps = nextRepTarget;
      note = "Holding " + lastWt + " lb and building toward " + targetReps +
        " reps before taking the larger load jump";
    } else {
      targetReps = Math.min(maxReps, Math.max(defaultTargetReps, lastTargetReps));
      note = "Holding " + lastWt + " lb until reps support the next increase";
    }
  } else if (weight > lastWt) {
    targetReps = defaultTargetReps;
    note = "Load increased within the progression guardrail; reps reset to the programmed target";
  } else if (weight < defaultWt || correctionSteps !== 0) {
    note = "Programmed load recalibrated from recent performance: " + defaultWt + " → " + weight + " lb";
  }

  return { weight, targetReps, note };
}

// Shared source of truth for all recommended working loads.
function getExerciseLoadRecommendation(ex, perf, targetWeek, wkData, mesoPrefix, minStep, baseTarget) {
  if (ex.wt == null || wkData.deload) return { weight: baseTarget, targetReps: mesoPrefix === "Meso 5" ? getMeso5TargetReps(ex) : null, note: null, smartTarget: null, smartTargetReps: null };
  if (mesoPrefix === "Meso 5") {
    const r = getMeso5LoadRecommendation(ex, perf, targetWeek, wkData.rir, minStep, baseTarget);
    return { weight: r.weight, targetReps: r.targetReps, note: r.note, smartTarget: r.weight != null && r.weight !== baseTarget ? r.weight : null, smartTargetReps: r.targetReps !== getMeso5TargetReps(ex) ? r.targetReps : null };
  }
  if (!perf || perf.avgWt == null) return { weight: baseTarget, targetReps: null, note: null, smartTarget: null, smartTargetReps: null };
  const avgWt = Number(perf.avgWt), avgReps = Number(perf.avgReps), lastWk = Number(perf.weekNumber) || 0;
  if (!Number.isFinite(avgWt) || !Number.isFinite(avgReps) || lastWk > targetWeek) return { weight: baseTarget, targetReps: null, note: null, smartTarget: null, smartTargetReps: null };
  if (lastWk === targetWeek) {
    const hold = Math.round(avgWt / minStep) * minStep;
    return { weight: hold, targetReps: null, note: null, smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: null };
  }
  if (ex.rirCap != null) {
    const rirTarget = parseInt(wkData.rir);
    if (!isNaN(rirTarget) && rirTarget < ex.rirCap) {
      const hold = Math.round(avgWt / minStep) * minStep;
      return { weight: hold, targetReps: null, note: `⚠ Holding — week target (${rirTarget} RIR) exceeds ${ex.rirCap}+ RIR safety cap`, smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: null };
    }
  }
  // Knee-sensitive lifts never receive automatic load increases. The athlete can
  // make a deliberate manual increase after repeatable, symptom-stable sessions.
  if (ex.noAutoLoadIncrease) {
    const hold = Math.max(0, Math.round(avgWt / minStep) * minStep);
    return { weight: hold, targetReps: null, note: "Knee-sensitive lift: load held automatically; increase manually only after symptom-stable sessions", smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: null };
  }
  const [minReps, maxRaw] = ex.reps.split("-").map(Number), maxReps = maxRaw || minReps;
  let adjusted, note, repsAdj = null;
  const targetRir = perf.rir ? parseInt(perf.rir) : null;
  const rirDiff = perf.avgRir != null && targetRir != null ? Number(perf.avgRir) - targetRir : null;

  // Meso 7 progression is performance-led. Require complete set-by-set reps and
  // RIR data before advancing; averages or missing effort ratings cannot trigger progression.
  if (mesoPrefix === "Meso 7") {
    const hold = Math.max(0, Math.round(avgWt / minStep) * minStep);
    const setReps = Array.isArray(perf.setReps) ? perf.setReps.map(Number) : [];
    const setRirs = Array.isArray(perf.setRirs) ? perf.setRirs.map(v => v == null || v === "" ? NaN : Number(v)) : [];
    const expectedSets = Number(ex.sets) || 0;
    const completeSets = expectedSets > 0 && setReps.length === expectedSets && setRirs.length === expectedSets;
    const validSetData = completeSets &&
      setReps.every(v => Number.isFinite(v) && v > 0) &&
      setRirs.every(v => Number.isFinite(v) && v >= 0 && v <= 10);
    const [minReps, maxReps] = getRepRangeBounds(ex.reps);
    const targetRir = parseRirTarget(wkData.rir);
    const rirComfortable = validSetData && targetRir != null &&
      setRirs.every(v => v >= targetRir - 0.5);
    const rirTooLow = validSetData && targetRir != null &&
      setRirs.some(v => v <= targetRir - 2);
    const anySetBelowFloor = setReps.some(v => Number.isFinite(v) && v < minReps);
    const allSetsAtCeiling = validSetData && setReps.every(v => v >= maxReps);

    if (ex.noAutoLoadIncrease) {
      return { weight: hold, targetReps: null, note: "Knee-sensitive lift: automatic load increases are disabled; only progress manually when pain-free and symptoms remain stable the next morning", smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: null };
    }
    if (!validSetData) {
      return { weight: hold, targetReps: null, note: "Hold progression — log reps and RIR for every set before an automatic increase", smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: null };
    }
    if (anySetBelowFloor || rirTooLow) {
      return { weight: hold, targetReps: null, note: anySetBelowFloor
        ? `Hold load — at least one set fell below the ${minReps}-rep floor`
        : `Hold load — at least one set was materially below the ${wkData.rir} effort target`,
        smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: null };
    }
    if (ex.rest >= 120) {
      if (allSetsAtCeiling && rirComfortable) {
        const increased = hold + minStep;
        return { weight: increased, targetReps: minReps, note: `Load-led progression — all ${expectedSets} sets reached ${maxReps} reps with RIR on target`, smartTarget: increased !== baseTarget ? increased : null, smartTargetReps: minReps };
      }
      return { weight: hold, targetReps: null, note: "Hold load; build consistent reps across all sets before increasing weight", smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: null };
    }
    const priorTarget = Number(perf.targetReps);
    const currentTarget = Number.isFinite(priorTarget)
      ? Math.max(minReps, Math.min(maxReps, Math.round(priorTarget)))
      : Math.max(minReps, Math.min(maxReps, Number(ex.targetReps) || minReps));
    const nextTarget = Math.min(maxReps, currentTarget + (maxReps >= 20 ? 2 : 1));
    const allSetsAtTarget = setReps.every(v => v >= currentTarget);
    if (allSetsAtTarget && rirComfortable && currentTarget < maxReps) {
      return { weight: hold, targetReps: nextTarget, note: `Rep-led progression — all sets met ${currentTarget} reps with RIR on target`, smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: nextTarget };
    }
    if (allSetsAtCeiling && rirComfortable) {
      const increased = hold + minStep;
      return { weight: increased, targetReps: minReps, note: `Load increased after all sets reached ${maxReps} reps with RIR on target`, smartTarget: increased !== baseTarget ? increased : null, smartTargetReps: minReps };
    }
    return { weight: hold, targetReps: currentTarget, note: "Hold load and meet the current rep target consistently at the prescribed effort", smartTarget: hold !== baseTarget ? hold : null, smartTargetReps: currentTarget };
  }

  const weeklyAdd = wkData[getExCategory(ex.name, ex.rest)] || 0;
  if (avgReps < minReps) {
    const gap = minReps - avgReps;
    const down = rirDiff != null && rirDiff <= -2 ? Math.max(1, Math.ceil(gap / 2)) : Math.floor(gap / 2);
    if (down > 0) { adjusted = Math.round((avgWt - down * minStep) / minStep) * minStep; note = `↓ Reduced ${down > 1 ? `${down}× ` : ""}— only ${Math.round(avgReps)} reps last session (min ${minReps}), recalibrating for new range`; }
    else { adjusted = Math.round(avgWt / minStep) * minStep; note = `⏸ Holding @ ${Math.round(avgWt)} lb — ${Math.round(avgReps)} reps, 1 below floor, should resolve next session`; }
    repsAdj = maxReps;
  } else if (avgReps > maxReps) {
    adjusted = Math.round((avgWt + weeklyAdd + minStep) / minStep) * minStep;
    note = `↑ Bumped — ${Math.round(avgReps)} reps @ ${Math.round(avgWt)} lb last session (exceeded range)`;
  } else {
    let add = weeklyAdd;
    if (rirDiff != null) {
      if (rirDiff >= 2) { add += minStep; note = `↑↑ Extra bump — ${Math.round(perf.avgRir)} RIR logged vs ${targetRir} target`; }
      else if (rirDiff <= -3) { adjusted = Math.round((avgWt - minStep) / minStep) * minStep; note = `↓ Reduced — ${Math.round(perf.avgRir)} RIR logged (too far below ${targetRir} target)`; }
      else if (rirDiff <= -2) { adjusted = Math.round(avgWt / minStep) * minStep; note = `⏸ Holding — ${Math.round(perf.avgRir)} RIR logged (grinding past ${targetRir} target)`; }
    }
    if (adjusted === undefined) {
      adjusted = Math.round((avgWt + add) / minStep) * minStep;
      const tag = perf.rir ? ` (${perf.rir})` : "";
      if (avgWt < ex.wt - minStep / 2) note = `↓ ${Math.round(avgWt)} lb used last${tag} → ${adjusted} lb this week`;
      else if (avgWt > ex.wt + minStep / 2) note = `↑ ${Math.round(avgWt)} lb used last${tag} → ${adjusted} lb this week`;
    }
    if (adjusted === Math.round(avgWt / minStep) * minStep && (rirDiff == null || rirDiff >= 0)) repsAdj = maxReps;
  }
  if (adjusted === undefined || (adjusted === baseTarget && repsAdj == null)) return { weight: baseTarget, targetReps: null, note: null, smartTarget: null, smartTargetReps: null };
  return { weight: adjusted, targetReps: repsAdj, note: note || null, smartTarget: adjusted !== baseTarget ? adjusted : null, smartTargetReps: repsAdj };
}
// ============================================================
// MESOCYCLE DEFINITIONS
// Each mesocycle has its own routines, weeks config, and date range.
// The app auto-selects the active meso based on today's date,
// or the user can switch manually.
// ============================================================

// Helper: clone routines with overridden sets and weights for deload
function makeDeloadRoutines(baseRoutines, deloadWeights) {
  const result = {};
  Object.entries(baseRoutines).forEach(([key, routine]) => {
    result[key] = {
      ...routine,
      sections: routine.sections.map(sec => ({
        ...sec,
        exercises: sec.exercises.map(ex => {
          const dlWt = deloadWeights[ex.name];
          return { ...ex, sets: 2, wt: dlWt !== undefined ? dlWt : (ex.wt ? Math.round(ex.wt * 0.5 / 5) * 5 : null) };
        })
      }))
    };
  });
  return result;
}

// Base Meso 1 routines (used for both Meso 1 and pre-Meso deload)
const MESO1_ROUTINES = {
  "Upper A": {
    day: "D1", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Flat Bench Press", muscles: "Chest", sets: 3, reps: "8-10", rest: 150, wt: 120,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-bench-press.html", src: "M&S" },
        { name: "Smith Incline Press", muscles: "Upper Chest", sets: 3, reps: "10-12", rest: 120, wt: 75,
          vid: "https://www.muscleandstrength.com/exercises/incline-smith-machine-bench-press.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Chin-Ups (Wide Overhand)", muscles: "Lats · Upper Back", sets: 3, reps: "6-10", rest: 150, wt: null, bodyweight: true,
          bands: ["Green", "Purple", "Black", "Red", "None"],
          vid: "https://www.muscleandstrength.com/exercises/wide-grip-pull-up.html", src: "M&S" },
        { name: "Seated Cable Row (Neutral)", muscles: "Upper Back · Lats", sets: 3, reps: "10-12", rest: 120, wt: 140,
          vid: "https://www.muscleandstrength.com/exercises/seated-row.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "Cable Lateral Raise", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 15,
          vid: "https://www.muscleandstrength.com/exercises/two-arm-cable-lateral-raise.html", src: "M&S" },
        { name: "Cable Face Pull (Rope)", muscles: "Rear Delts", sets: 3, reps: "15-20", rest: 60, wt: 70,
          vid: "https://www.muscleandstrength.com/exercises/cable-face-pull", src: "M&S" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable EZ Bar Curl", muscles: "Biceps", sets: 3, reps: "10-12", rest: 90, wt: 65,
          vid: "https://www.muscleandstrength.com/exercises/cable-curl.html", src: "M&S" },
        { name: "Cable OH Tricep Extension", muscles: "Triceps", sets: 3, reps: "10-12", rest: 90, wt: 60,
          vid: "https://www.muscleandstrength.com/exercises/standing-low-pulley-overhead-tricep-extension-(rope-extension).html", src: "M&S" },
      ]},
    ]
  },
  "Lower A": {
    day: "D2", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Front Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 105,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-front-squat.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Smith Stiff-Leg Deadlift", muscles: "Hams · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 115,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-stiff-leg-deadlift.html", src: "M&S" },
      ]},
      { name: "Quads (Volume)", exercises: [
        { name: "Landmine Goblet Squat", muscles: "Quads · Glutes", sets: 3, reps: "12-15", rest: 90, wt: 30,
          vid: "https://www.muscleandstrength.com/exercises/landmine-goblet-squat", src: "M&S" },
      ]},
      { name: "Calves + Core + Delts", exercises: [
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 3, reps: "12-15", rest: 60, wt: 115,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
        { name: "Cable Crunch (Kneeling)", muscles: "Abs", sets: 3, reps: "12-15", rest: 60, wt: 45,
          vid: "https://www.muscleandstrength.com/exercises/cable-crunch.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 2, reps: "12-15", rest: 60, wt: 40,
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
  "Upper B": {
    day: "D3", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Close-Grip Bench", muscles: "Chest · Triceps", sets: 3, reps: "8-10", rest: 150, wt: 75,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-close-grip-bench-press.html", src: "M&S" },
        { name: "Cable Fly (Low-to-High)", muscles: "Chest", sets: 2, reps: "15-20", rest: 90, wt: 15,
          vid: "https://www.muscleandstrength.com/exercises/cable-lower-chest-raise.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Cable Lat Pulldown (Close)", muscles: "Lats", sets: 3, reps: "10-12", rest: 120, wt: 180,
          vid: "https://www.muscleandstrength.com/exercises/close-grip-pull-down.html", src: "M&S" },
        { name: "Landmine Row (Per Arm)", muscles: "Upper Back · Lats", sets: 3, reps: "10-12", rest: 90, wt: 20,
          vid: "https://www.muscleandstrength.com/exercises/one-arm-bent-over-row.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "Cable Cross-Body Lateral", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 10,
          vid: "https://www.muscleandstrength.com/exercises/one-arm-cable-lateral-raise.html", src: "M&S" },
        { name: "Cable Rear Delt Fly", muscles: "Rear Delts", sets: 3, reps: "15-20", rest: 60, wt: 10,
          vid: "https://www.muscleandstrength.com/exercises/standing-cable-flys.html", src: "M&S" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable Bayesian Curl", muscles: "Biceps", sets: 3, reps: "10-12", rest: 90, wt: 20,
          vid: "https://barbend.com/bayesian-curl/", src: "BarBend" },
        { name: "Cable Pushdown (Bar)", muscles: "Triceps", sets: 3, reps: "10-12", rest: 90, wt: 65,
          vid: "https://www.muscleandstrength.com/exercises/tricep-extension.html", src: "M&S" },
      ]},
    ]
  },
  "Lower B": {
    day: "D4", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Back Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 115,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-squat.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Smith Good Morning", muscles: "Hams · Glutes", sets: 3, reps: "10-12", rest: 120, wt: 75,
          vid: "https://www.tiktok.com/@drmikeisraetel/video/7340302191909031211", src: "Dr. Mike" },
      ]},
      { name: "Glutes", exercises: [
        { name: "Smith Lunge (Front Elevated)", muscles: "Glutes · Quads", sets: 2, reps: "12-15", rest: 90, wt: 40,
          vid: "https://www.muscleandstrength.com/exercises/front-foot-elevated-smith-machine-split-squat", src: "M&S" },
      ]},
      { name: "Calves + Core + Delts", exercises: [
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 3, reps: "12-15", rest: 60, wt: 115,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
        { name: "Hanging Knee Raise", muscles: "Abs", sets: 3, reps: "12-15", rest: 60, wt: null, bodyweight: true, bodyweight: true,
          vid: "https://www.muscleandstrength.com/exercises/hanging-knee-raise.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 2, reps: "12-15", rest: 60, wt: 40,
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
};

// Deload weights from master brief (50% of Meso 1 W1, rounded)
const DELOAD_WEIGHTS = {
  "Smith Flat Bench Press": 60, "Smith Incline Press": 40,
  "Chin-Ups (Wide Overhand)": null, "Seated Cable Row (Neutral)": 70,
  "Cable Lateral Raise": 10, "Cable Face Pull (Rope)": 35,
  "Cable EZ Bar Curl": 35, "Cable OH Tricep Extension": 30,
  "Smith Front Squat": 55, "Smith Stiff-Leg Deadlift": 60,
  "Landmine Goblet Squat": 15, "Smith Deficit Calf Raise": 60,
  "Cable Crunch (Kneeling)": 25, "Cable Upright Row": 20,
  "Smith Close-Grip Bench": 40, "Cable Fly (Low-to-High)": 10,
  "Cable Lat Pulldown (Close)": 90, "Landmine Row (Per Arm)": 10,
  "Cable Cross-Body Lateral": 5, "Cable Rear Delt Fly": 5,
  "Cable Bayesian Curl": 10, "Cable Pushdown (Bar)": 35,
  "Smith Back Squat": 60, "Smith Good Morning": 40,
  "Smith Lunge (Front Elevated)": 20, "Hanging Knee Raise": null,
};

const DELOAD_ROUTINES = makeDeloadRoutines(MESO1_ROUTINES, DELOAD_WEIGHTS);

// ============================================================
// MESO 2 ROUTINES — May 26 – Jul 5, 2026
// ============================================================
const MESO2_ROUTINES = {
  "Upper A": {
    day: "D1", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Flat Bench Press", muscles: "Chest", sets: 3, reps: "8-10", rest: 150, wt: 125,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-bench-press.html", src: "M&S" },
        { name: "Smith Incline Press", muscles: "Upper Chest", sets: 3, reps: "10-12", rest: 150, wt: 80,
          vid: "https://www.muscleandstrength.com/exercises/incline-smith-machine-bench-press.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Chin-Ups (Wide Overhand)", muscles: "Lats · Upper Back", sets: 3, reps: "6-10", rest: 150, wt: null, bodyweight: true,
          vid: "https://www.muscleandstrength.com/exercises/wide-grip-pull-up.html", src: "M&S" },
        { name: "Seated Cable Row (Neutral)", muscles: "Upper Back · Lats", sets: 3, reps: "8-12", rest: 120, wt: 160,
          vid: "https://www.muscleandstrength.com/exercises/seated-row.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "Cable Lateral Raise", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 5,
          vid: "https://www.muscleandstrength.com/exercises/two-arm-cable-lateral-raise.html", src: "M&S" },
        { name: "Cable Face Pull (Rope)", muscles: "Rear Delts", sets: 4, reps: "15-20", rest: 60, wt: 72.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-face-pull", src: "M&S" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable EZ Bar Curl", muscles: "Biceps", sets: 4, reps: "8-12", rest: 90, wt: 47.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-curl.html", src: "M&S" },
        { name: "Cable OH Tricep Extension", muscles: "Triceps", sets: 3, reps: "8-12", rest: 90, wt: 55,
          vid: "https://www.muscleandstrength.com/exercises/standing-low-pulley-overhead-tricep-extension-(rope-extension).html", src: "M&S" },
      ]},
    ]
  },
  "Lower A": {
    day: "D2", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Front Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 110,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-front-squat.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Smith Stiff-Leg Deadlift", muscles: "Hams · Glutes", sets: 3, reps: "8-10", rest: 120, wt: 120,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-stiff-leg-deadlift.html", src: "M&S" },
      ]},
      { name: "Quads (Volume)", exercises: [
        { name: "Leg Extension", muscles: "Quads", sets: 3, reps: "12-15", rest: 60, wt: 75,
          vid: "https://www.muscleandstrength.com/exercises/leg-extension.html", src: "M&S" },
      ]},
      { name: "Calves + Core + Delts", exercises: [
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 4, reps: "12-15", rest: 30, wt: 120,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
        { name: "Cable Crunch (Kneeling)", muscles: "Abs", sets: 3, reps: "12-15", rest: 60, wt: 52.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-crunch.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 2, reps: "12-15", rest: 60, wt: 42.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
  "Upper B": {
    day: "D3", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Close-Grip Bench", muscles: "Chest · Triceps", sets: 3, reps: "8-10", rest: 150, wt: 100,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-close-grip-bench-press.html", src: "M&S" },
        { name: "Cable Fly (Low-to-High)", muscles: "Chest", sets: 3, reps: "15-20", rest: 60, wt: 17.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-lower-chest-raise.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Cable Lat Pulldown (Close)", muscles: "Lats", sets: 3, reps: "8-12", rest: 120, wt: 182.5,
          vid: "https://www.muscleandstrength.com/exercises/close-grip-pull-down.html", src: "M&S" },
        { name: "Landmine Row (Per Arm)", muscles: "Upper Back · Lats", sets: 3, reps: "8-12", rest: 120, wt: 22.5,
          vid: "https://www.muscleandstrength.com/exercises/one-arm-bent-over-row.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "DB Lateral Raise", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 10,
          vid: "https://www.youtube.com/watch?v=4hTUCDUQaNA", src: "YouTube" },
        { name: "DB Rear Delt Fly", muscles: "Rear Delts", sets: 4, reps: "15-20", rest: 60, wt: 10,
          vid: "https://www.youtube.com/shorts/LsT-bR_zxLo", src: "YouTube" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable Bayesian Curl", muscles: "Biceps", sets: 4, reps: "8-12", rest: 90, wt: 22.5,
          vid: "https://barbend.com/bayesian-curl/", src: "BarBend" },
        { name: "Cable Pushdown (Bar)", muscles: "Triceps", sets: 3, reps: "8-12", rest: 90, wt: 67.5,
          vid: "https://www.muscleandstrength.com/exercises/tricep-extension.html", src: "M&S" },
      ]},
    ]
  },
  "Lower B": {
    day: "D4", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Back Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 120,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-squat.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Barbell RDL", muscles: "Hamstrings · Glutes", sets: 3, reps: "8-10", rest: 120, wt: 95,
          vid: "https://www.youtube.com/watch?v=_oyxCn2iSjU", src: "YouTube" },
      ]},
      { name: "Glutes", exercises: [
        { name: "Smith Lunge (Front Elevated)", muscles: "Glutes · Quads", sets: 3, reps: "12-15", rest: 120, wt: 45,
          vid: "https://www.muscleandstrength.com/exercises/front-foot-elevated-smith-machine-split-squat", src: "M&S" },
      ]},
      { name: "Calves + Core + Delts", exercises: [
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 4, reps: "12-15", rest: 30, wt: 115,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
        { name: "Hanging Knee Raise", muscles: "Abs", sets: 3, reps: "12-15", rest: 60, wt: 5,
          vid: "https://www.muscleandstrength.com/exercises/hanging-knee-raise.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 2, reps: "12-15", rest: 60, wt: 42.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
};

// ============================================================
// MESO 3 ROUTINES
// W1 loads sourced from M2 W1–2 effort levels (3–4 RIR), not M2 peak.
// This is automatic: M3 uses a fresh localStorage key so M2 peak data
// never pollutes M3 W1 suggestions — W1 uses config wt directly.
// Pressing exercises carry rirCap:2 (eye-issue guardrail — no Valsalva).
// ============================================================
const MESO3_ROUTINES = {
  "Upper A": {
    day: "D1", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Flat Bench Press", muscles: "Chest", sets: 3, reps: "10-15", rest: 150, wt: 110,
          rirCap: 2, note: "Exhale through press · 2+ RIR minimum · no Valsalva",
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-bench-press.html", src: "M&S" },
        { name: "Smith Incline Press", muscles: "Upper Chest", sets: 3, reps: "10-15", rest: 150, wt: 70,
          rirCap: 2, note: "Exhale through press · 2+ RIR minimum · no Valsalva",
          vid: "https://www.muscleandstrength.com/exercises/incline-smith-machine-bench-press.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Chin-Ups (Wide Overhand)", muscles: "Lats · Upper Back", sets: 3, reps: "8-12", rest: 150, wt: null, bodyweight: true,
          bands: ["Green", "Purple", "Black", "Red", "None"],
          vid: "https://www.muscleandstrength.com/exercises/wide-grip-pull-up.html", src: "M&S" },
        { name: "Seated Cable Row (Neutral)", muscles: "Upper Back · Lats", sets: 3, reps: "8-12", rest: 120, wt: 165,
          vid: "https://www.muscleandstrength.com/exercises/seated-row.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "Cable Lateral Raise", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 2.5,
          vid: "https://www.muscleandstrength.com/exercises/two-arm-cable-lateral-raise.html", src: "M&S" },
        { name: "Cable Face Pull (Rope)", muscles: "Rear Delts", sets: 4, reps: "15-20", rest: 60, wt: 70,
          vid: "https://www.muscleandstrength.com/exercises/cable-face-pull", src: "M&S" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable EZ Bar Curl", muscles: "Biceps", sets: 4, reps: "8-12", rest: 90, wt: 47.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-curl.html", src: "M&S" },
        { name: "Cable OH Tricep Extension", muscles: "Triceps", sets: 3, reps: "8-12", rest: 90, wt: 55,
          calibration: true,
          vid: "https://www.muscleandstrength.com/exercises/standing-low-pulley-overhead-tricep-extension-(rope-extension).html", src: "M&S" },
      ]},
    ]
  },
  "Lower A": {
    day: "D2", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Front Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 120,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-front-squat.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Smith Stiff-Leg Deadlift", muscles: "Hams · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 130,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-stiff-leg-deadlift.html", src: "M&S" },
      ]},
      { name: "Quads (Volume)", exercises: [
        { name: "Leg Extension", muscles: "Quads", sets: 3, reps: "15-20", rest: 60, wt: 75,
          calibration: true,
          vid: "https://www.muscleandstrength.com/exercises/leg-extension.html", src: "M&S" },
      ]},
      { name: "Calves + Core + Delts", exercises: [
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 4, reps: "15-20", rest: 60, wt: 120,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
        { name: "Cable Crunch (Kneeling)", muscles: "Abs", sets: 3, reps: "12-15", rest: 60, wt: 62.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-crunch.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 42.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
  "Upper B": {
    day: "D3", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Close-Grip Bench", muscles: "Chest · Triceps", sets: 3, reps: "10-15", rest: 150, wt: 90,
          rirCap: 2, note: "Exhale through press · 2+ RIR minimum · no Valsalva",
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-close-grip-bench-press.html", src: "M&S" },
        { name: "Cable Fly (Low-to-High)", muscles: "Chest", sets: 3, reps: "15-20", rest: 60, wt: 15,
          vid: "https://www.muscleandstrength.com/exercises/cable-lower-chest-raise.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Cable Lat Pulldown (Close)", muscles: "Lats", sets: 3, reps: "8-12", rest: 120, wt: 187.5,
          vid: "https://www.muscleandstrength.com/exercises/close-grip-pull-down.html", src: "M&S" },
        { name: "Landmine Row (Per Arm)", muscles: "Upper Back · Lats", sets: 3, reps: "8-12", rest: 120, wt: 27.5,
          vid: "https://www.muscleandstrength.com/exercises/one-arm-bent-over-row.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "DB Lateral Raise", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 10,
          vid: "https://www.youtube.com/watch?v=4hTUCDUQaNA", src: "YouTube" },
        { name: "DB Rear Delt Fly", muscles: "Rear Delts", sets: 4, reps: "15-20", rest: 60, wt: 10,
          vid: "https://www.youtube.com/shorts/LsT-bR_zxLo", src: "YouTube" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable Bayesian Curl", muscles: "Biceps", sets: 4, reps: "8-12", rest: 90, wt: 22.5,
          calibration: true,
          vid: "https://barbend.com/bayesian-curl/", src: "BarBend" },
        { name: "Cable Pushdown (Bar)", muscles: "Triceps", sets: 3, reps: "8-12", rest: 90, wt: 67.5,
          vid: "https://www.muscleandstrength.com/exercises/tricep-extension.html", src: "M&S" },
      ]},
    ]
  },
  "Lower B": {
    day: "D4", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Back Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 125,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-squat.html", src: "M&S" },
      ]},
      { name: "Calves", exercises: [
        // De-stacked from axial: calf raise inserted between squat and RDL
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 4, reps: "15-20", rest: 60, wt: 120,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Barbell RDL", muscles: "Hamstrings · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 105,
          vid: "https://www.youtube.com/watch?v=_oyxCn2iSjU", src: "YouTube" },
      ]},
      { name: "Glutes", exercises: [
        { name: "Smith Hip Thrust", muscles: "Glutes", sets: 3, reps: "8-12", rest: 120, wt: 135,
          vid: "https://www.muscleandstrength.com/exercises/barbell-hip-thrust.html", src: "M&S" },
      ]},
      { name: "Core + Delts", exercises: [
        { name: "Hanging Knee Raise", muscles: "Abs", sets: 3, reps: "12-15", rest: 60, wt: 5,
          vid: "https://www.muscleandstrength.com/exercises/hanging-knee-raise.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 42.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
};

// ============================================================================
// MESO 4 — Aug 24 → Oct 11, 2026. 5 acc weeks; W4 D3/D4 shift past Bristol (Sep 17); deload Oct 1–4 + beach rest. 6 exercises per session, project MEVs enforced.
// One exercise per muscle on upper days (chest/back 5 sets @ 2:00/1:45 rest, delts/arms 3–4).
// addSets: {weekNumber: n} — extra sets added from that accumulation week onward.
// calibrationWeeks: [n,...] — restrict the to-failure calibration marker to those weeks.
// ============================================================================
const MESO4_ROUTINES = {
  "Upper A": {
    day: "D1", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Flat Bench Press", muscles: "Chest", sets: 5, reps: "10-15", rest: 120, wt: 120,
          note: "Exhale through press · no Valsalva · W5 stop at 1 RIR (bar can pin)",
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-bench-press.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Cable Lat Pulldown (Close)", muscles: "Lats", sets: 5, reps: "8-12", rest: 120, wt: 190,
          vid: "https://www.muscleandstrength.com/exercises/close-grip-pull-down.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "DB Lateral Raise", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 10,
          addSets: { 3: 1 },
          vid: "https://www.youtube.com/watch?v=4hTUCDUQaNA", src: "YouTube" },
        { name: "Cable Face Pull (Rope)", muscles: "Rear Delts", sets: 4, reps: "15-20", rest: 60, wt: 72.5,
          vid: "https://www.muscleandstrength.com/exercises/cable-face-pull", src: "M&S" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable EZ Bar Curl", muscles: "Biceps", sets: 4, reps: "8-12", rest: 90, wt: 50,
          vid: "https://www.muscleandstrength.com/exercises/cable-curl.html", src: "M&S" },
        { name: "Cable OH Tricep Extension", muscles: "Triceps", sets: 3, reps: "10-15", rest: 90, wt: 45,
          calibration: true, addSets: { 3: 1 },
          vid: "https://www.muscleandstrength.com/exercises/standing-low-pulley-overhead-tricep-extension-(rope-extension).html", src: "M&S" },
      ]},
    ]
  },
  "Lower A": {
    day: "D2", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Front Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 135,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-front-squat.html", src: "M&S" },
        { name: "Leg Extension", muscles: "Quads", sets: 3, reps: "15-20", rest: 60, wt: 80,
          calibration: true, addSets: { 3: 1 },
          vid: "https://www.muscleandstrength.com/exercises/leg-extension.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Smith Stiff-Leg Deadlift", muscles: "Hams · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 145,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-stiff-leg-deadlift.html", src: "M&S" },
      ]},
      { name: "Calves + Core + Delts", exercises: [
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 4, reps: "15-20", rest: 60, wt: 135,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
        { name: "Cable Crunch (Kneeling)", muscles: "Abs", sets: 3, reps: "12-15", rest: 60, wt: 80,
          calibration: true, calibrationWeeks: [1],
          vid: "https://www.muscleandstrength.com/exercises/cable-crunch.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 47.5,
          note: "Wide grip · elbows lead · stop just below shoulder height",
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
  "Upper B": {
    day: "D3", sections: [
      { name: "Chest", exercises: [
        { name: "Smith Incline Press", muscles: "Upper Chest", sets: 5, reps: "10-15", rest: 120, wt: 80,
          note: "Exhale through press · no Valsalva · W5 stop at 1 RIR (bar can pin)",
          vid: "https://www.muscleandstrength.com/exercises/incline-smith-machine-bench-press.html", src: "M&S" },
      ]},
      { name: "Back", exercises: [
        { name: "Seated Cable Row (Neutral)", muscles: "Upper Back · Lats", sets: 5, reps: "8-12", rest: 120, wt: 175,
          vid: "https://www.muscleandstrength.com/exercises/seated-row.html", src: "M&S" },
      ]},
      { name: "Shoulders", exercises: [
        { name: "Cable Cross-Body Lateral", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 5,
          addSets: { 3: 1 },
          note: "Single arm, low pulley, arm across body · 3 sets per arm · M1 ceiling was 7.5×15 @0-1 RIR",
          vid: "https://www.muscleandstrength.com/exercises/one-arm-cable-lateral-raise.html", src: "M&S" },
        { name: "Cable Rear Delt Fly", muscles: "Rear Delts", sets: 4, reps: "15-20", rest: 60, wt: 2.5,
          note: "Rep-progression exercise — stack ~2.5 is the load (M1 ran 0–2.5 all meso). Flat weight is NOT a stall; build reps to 20, then try 5",
          vid: "https://www.muscleandstrength.com/exercises/standing-cable-flys.html", src: "M&S" },
      ]},
      { name: "Arms", exercises: [
        { name: "Cable Bayesian Curl", muscles: "Biceps", sets: 4, reps: "8-12", rest: 90, wt: 22.5,
          calibration: true,
          vid: "https://barbend.com/bayesian-curl/", src: "BarBend" },
        { name: "Cable Pushdown (Bar)", muscles: "Triceps", sets: 3, reps: "8-12", rest: 90, wt: 70,
          addSets: { 3: 1 },
          vid: "https://www.muscleandstrength.com/exercises/tricep-extension.html", src: "M&S" },
      ]},
    ]
  },
  "Lower B": {
    day: "D4", sections: [
      { name: "Quads", exercises: [
        { name: "Smith Back Squat", muscles: "Quads · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 135,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-squat.html", src: "M&S" },
      ]},
      { name: "Calves", exercises: [
        // De-stacked from axial: calf raise between squat and RDL
        { name: "Smith Deficit Calf Raise", muscles: "Calves", sets: 4, reps: "15-20", rest: 60, wt: 135,
          vid: "https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html", src: "M&S" },
      ]},
      { name: "Hamstrings", exercises: [
        { name: "Barbell RDL", muscles: "Hamstrings · Glutes", sets: 3, reps: "8-10", rest: 150, wt: 115,
          vid: "https://www.youtube.com/watch?v=_oyxCn2iSjU", src: "YouTube" },
      ]},
      { name: "Glutes", exercises: [
        { name: "Smith Hip Thrust", muscles: "Glutes", sets: 3, reps: "8-12", rest: 120, wt: 130,
          addSets: { 3: 1 },
          vid: "https://www.muscleandstrength.com/exercises/barbell-hip-thrust.html", src: "M&S" },
      ]},
      { name: "Core + Delts", exercises: [
        { name: "Hanging Straight-Leg Raise", muscles: "Abs", sets: 3, reps: "8-15", rest: 60, wt: null, bodyweight: true,
          note: "Legs straight, no swing. Progress: reps → toes higher → 5 lb DB between feet at 3×15",
          vid: "https://www.muscleandstrength.com/exercises/hanging-leg-raise.html", src: "M&S" },
        { name: "Cable Upright Row", muscles: "Side Delts", sets: 3, reps: "15-20", rest: 60, wt: 47.5,
          note: "Wide grip · elbows lead · stop just below shoulder height",
          vid: "https://www.muscleandstrength.com/exercises/cable-upright-row.html", src: "M&S" },
      ]},
    ]
  },
};

// MESO 5 — Oct 12–Nov 22, 2026. Five accumulation weeks plus one deload week.
// Thanksgiving is now a normal training period; Christmas travel is outside this mesocycle. Knee-sensitive quad work remains optional.
const MESO5_ROUTINES = {
  "Upper A": { day:"D1", sections:[
    {name:"Chest",exercises:[{name:"Smith Flat Bench Press",muscles:"Chest",sets:5,reps:"8-12",targetReps:10,rest:120,wt:120,vid:"https://www.muscleandstrength.com/exercises/smith-machine-bench-press.html",src:"M&S"}]},
    {name:"Back",exercises:[{name:"Cable Lat Pulldown (Close)",muscles:"Lats",sets:5,reps:"8-12",targetReps:10,rest:120,wt:190,vid:"https://www.muscleandstrength.com/exercises/close-grip-pull-down.html",src:"M&S"}]},
    {name:"Shoulders",exercises:[
      {name:"DB Lateral Raise",muscles:"Side Delts",sets:3,reps:"12-20",targetReps:15,rest:60,wt:10,addSets:{3:1},vid:"https://www.youtube.com/watch?v=4hTUCDUQaNA",src:"YouTube"},
      {name:"Cable Face Pull (Rope)",muscles:"Rear Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:72.5,vid:"https://www.muscleandstrength.com/exercises/cable-face-pull",src:"M&S"}]},
    {name:"Arms",exercises:[
      {name:"Cable EZ Bar Curl",muscles:"Biceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:50,vid:"https://www.muscleandstrength.com/exercises/cable-curl.html",src:"M&S"},
      {name:"Cable OH Tricep Extension",muscles:"Triceps",sets:3,reps:"10-15",targetReps:12,rest:90,wt:45,calibration:true,addSets:{3:1},vid:"https://www.muscleandstrength.com/exercises/standing-low-pulley-overhead-tricep-extension-(rope-extension).html",src:"M&S"}]}
  ]},
  "Lower A": { day:"D2", sections:[
    {name:"Quads",exercises:[
      {name:"Smith Front Squat",muscles:"Quads · Glutes",sets:3,reps:"8-10",targetReps:10,rest:150,wt:135,rirCap:4,noAutoLoadIncrease:true,note:"Optional: skip if knee symptoms are present or worsen; reintroduce conservatively and stop if painful",vid:"https://www.muscleandstrength.com/exercises/smith-machine-front-squat.html",src:"M&S"},
      {name:"Leg Extension",muscles:"Quads",sets:3,reps:"12-20",targetReps:15,rest:90,wt:80,rirCap:4,noAutoLoadIncrease:true,note:"Optional: skip if knee symptoms are present or worsen; use controlled, pain-free range only",vid:"https://www.muscleandstrength.com/exercises/leg-extension.html",src:"M&S"}]},
    {name:"Hamstrings",exercises:[{name:"Smith Stiff-Leg Deadlift",muscles:"Hams · Glutes",sets:3,reps:"8-12",targetReps:10,rest:150,wt:145,vid:"https://www.muscleandstrength.com/exercises/smith-machine-stiff-leg-deadlift.html",src:"M&S"}]},
    {name:"Calves",exercises:[{name:"Smith Deficit Calf Raise",muscles:"Calves",sets:4,reps:"10-20",targetReps:15,rest:60,wt:135,note:"Keep only if pain-free and not worse later or next morning",vid:"https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html",src:"M&S"}]},
    {name:"Core + Delts",exercises:[
      {name:"Cable Crunch (Kneeling)",muscles:"Abs",sets:3,reps:"10-20",targetReps:15,rest:60,wt:80,calibration:true,calibrationWeeks:[1],vid:"https://www.muscleandstrength.com/exercises/cable-crunch.html",src:"M&S"},
      {name:"Cable Upright Row",muscles:"Side Delts",sets:3,reps:"12-20",targetReps:15,rest:60,wt:47.5,note:"Wide grip; elbows lead; stop below shoulder height",vid:"https://www.muscleandstrength.com/exercises/cable-upright-row.html",src:"M&S"}]}
  ]},
  "Upper B": { day:"D3", sections:[
    {name:"Chest",exercises:[{name:"Smith Incline Press",muscles:"Upper Chest",sets:5,reps:"8-12",targetReps:10,rest:120,wt:80,vid:"https://www.muscleandstrength.com/exercises/incline-smith-machine-bench-press.html",src:"M&S"}]},
    {name:"Back",exercises:[{name:"Seated Cable Row (Neutral)",muscles:"Upper Back · Lats",sets:5,reps:"8-12",targetReps:10,rest:120,wt:175,vid:"https://www.muscleandstrength.com/exercises/seated-row.html",src:"M&S"}]},
    {name:"Shoulders",exercises:[
      {name:"Cable Cross-Body Lateral",muscles:"Side Delts",sets:3,reps:"12-20",targetReps:15,rest:60,wt:5,addSets:{3:1},note:"Single arm, low pulley, across body",vid:"https://www.muscleandstrength.com/exercises/one-arm-cable-lateral-raise.html",src:"M&S"},
      {name:"Cable Rear Delt Fly",muscles:"Rear Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:2.5,note:"Build reps to 20 before trying 5 lb",vid:"https://www.muscleandstrength.com/exercises/standing-cable-flys.html",src:"M&S"}]},
    {name:"Arms",exercises:[
      {name:"Cable Bayesian Curl",muscles:"Biceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:22.5,calibration:true,vid:"https://barbend.com/bayesian-curl/",src:"BarBend"},
      {name:"Cable Pushdown (Bar)",muscles:"Triceps",sets:3,reps:"10-15",targetReps:12,rest:90,wt:70,addSets:{3:1},vid:"https://www.muscleandstrength.com/exercises/tricep-extension.html",src:"M&S"}]}
  ]},
  "Lower B": { day:"D4", sections:[
    {name:"Quads",exercises:[{name:"Smith Back Squat",muscles:"Quads · Glutes",sets:3,reps:"8-10",targetReps:10,rest:150,wt:135,rirCap:4,noAutoLoadIncrease:true,note:"Optional: skip if knee symptoms are present or worsen; reintroduce conservatively and stop if painful",vid:"https://www.muscleandstrength.com/exercises/smith-machine-squat.html",src:"M&S"}]},
    {name:"Calves",exercises:[{name:"Smith Deficit Calf Raise",muscles:"Calves",sets:4,reps:"10-20",targetReps:15,rest:60,wt:135,note:"Keep only if pain-free and not worse later or next morning",vid:"https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html",src:"M&S"}]},
    {name:"Hamstrings",exercises:[{name:"Barbell RDL",muscles:"Hamstrings · Glutes",sets:3,reps:"8-12",targetReps:10,rest:150,wt:115,vid:"https://www.youtube.com/watch?v=_oyxCn2iSjU",src:"YouTube"}]},
    {name:"Glutes",exercises:[{name:"Smith Hip Thrust",muscles:"Glutes",sets:3,reps:"8-12",targetReps:10,rest:120,wt:130,addSets:{3:1},note:"Keep only if knee remains comfortable",vid:"https://www.muscleandstrength.com/exercises/barbell-hip-thrust.html",src:"M&S"}]},
    {name:"Core + Delts",exercises:[
      {name:"Hanging Straight-Leg Raise",muscles:"Abs",sets:3,reps:"8-15",targetReps:10,rest:60,wt:null,bodyweight:true,vid:"https://www.muscleandstrength.com/exercises/hanging-leg-raise.html",src:"M&S"},
      {name:"Cable Upright Row",muscles:"Side Delts",sets:3,reps:"12-20",targetReps:15,rest:60,wt:47.5,note:"Wide grip; stop below shoulder height",vid:"https://www.muscleandstrength.com/exercises/cable-upright-row.html",src:"M&S"}]}
  ]}
};

const MESO5_WEEKS = [
 // Default progression is the starting plan; actual performance/RIR can override it.
 // Values are cumulative additions to the programmed starting load, not week-over-week jumps.
 {rir:"4 RIR",note:"W1 · Conservative re-entry; use the programmed starting load",smith:0,cable:0,iso:0,deload:false},
 {rir:"3–4 RIR",note:"W2 · Default: +5 lb Smith / +2.5 lb cable compound; adjust from logged performance",smith:5,cable:2.5,iso:0,deload:false},
 {rir:"3 RIR",note:"W3 · Default: +5 lb Smith / +5 lb cable compound / +2.5 lb isolation; adapt to reps and RIR",smith:5,cable:5,iso:2.5,deload:false},
 {rir:"2–3 RIR",note:"W4 · Default: +10 lb Smith / +7.5 lb cable compound / +2.5 lb isolation; adapt to performance",smith:10,cable:7.5,iso:2.5,deload:false},
 {rir:"1–2 RIR",note:"W5 · Default: +10 lb Smith / +10 lb cable compound / +5 lb isolation; adapt to performance and keep knee-sensitive work symptom-limited",smith:10,cable:10,iso:5,deload:false},
 {rir:"4–5+ RIR",note:"DELOAD · 2 sets per exercise · use about 50% of the recent working load; no grinding",smith:0,cable:0,iso:0,deload:true},
];

// MESO 6 — Nov 23–Dec 27, 2026. Four accumulation weeks + full rest week.
// Thanksgiving week is a normal training week; Dec 21–27 is complete rest for travel.
// Chest/back remain the priority. Squats begin at 2 sets per lower day; no leg extensions.
// Progress squat volume only after repeatable, symptom-stable sessions. Upright rows
// and direct abs work remain at 3 sets per lower day.
const MESO6_ROUTINES = {
  "Upper A": { day:"D1", sections:[
    {name:"Chest",exercises:[{name:"Smith Flat Bench Press",muscles:"Chest",sets:5,reps:"8-12",targetReps:10,rest:150,wt:120,note:"Controlled reps; stop with at least 1–2 RIR",vid:"https://www.muscleandstrength.com/exercises/smith-machine-bench-press.html",src:"M&S"}]},
    {name:"Back",exercises:[{name:"Cable Lat Pulldown (Close)",muscles:"Lats",sets:5,reps:"8-12",targetReps:10,rest:150,wt:190,vid:"https://www.muscleandstrength.com/exercises/close-grip-pull-down.html",src:"M&S"}]},
    {name:"Shoulders",exercises:[
      {name:"DB Lateral Raise",muscles:"Side Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:15,vid:"https://www.youtube.com/watch?v=4hTUCDUQaNA",src:"YouTube"},
      {name:"Cable Face Pull (Rope)",muscles:"Rear Delts · Upper Back",sets:4,reps:"12-20",targetReps:15,rest:60,wt:75,vid:"https://www.muscleandstrength.com/exercises/cable-face-pull",src:"M&S"}]},
    {name:"Arms",exercises:[
      {name:"Cable EZ Bar Curl",muscles:"Biceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:52.5,vid:"https://www.muscleandstrength.com/exercises/cable-curl.html",src:"M&S"},
      {name:"Cable OH Tricep Extension",muscles:"Triceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:45,vid:"https://www.muscleandstrength.com/exercises/standing-low-pulley-overhead-tricep-extension-(rope-extension).html",src:"M&S"}]}
  ]},
  "Lower A": { day:"D2", sections:[
    {name:"Quads",exercises:[{name:"Smith Front Squat",muscles:"Quads · Glutes",sets:2,reps:"8-10",targetReps:8,rest:150,wt:110,rirCap:3,noAutoLoadIncrease:true,note:"Optional and symptom-limited. Use a comfortable range; stop if pain increases during the set or afterward. No forced depth.",vid:"https://www.muscleandstrength.com/exercises/smith-machine-front-squat.html",src:"M&S"}]},
    {name:"Hamstrings",exercises:[{name:"Smith Stiff-Leg Deadlift",muscles:"Hamstrings · Glutes",sets:3,reps:"8-12",targetReps:10,rest:150,wt:145,vid:"https://www.muscleandstrength.com/exercises/smith-machine-stiff-leg-deadlift.html",src:"M&S"}]},
    {name:"Calves",exercises:[{name:"Smith Deficit Calf Raise",muscles:"Calves",sets:4,reps:"10-20",targetReps:15,rest:60,wt:140,vid:"https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html",src:"M&S"}]},
    {name:"Core + Delts",exercises:[
      {name:"Cable Crunch (Kneeling)",muscles:"Abs",sets:3,reps:"10-20",targetReps:15,rest:60,wt:80,vid:"https://www.muscleandstrength.com/exercises/cable-crunch.html",src:"M&S"},
      {name:"Cable Upright Row",muscles:"Side Delts · Traps",sets:3,reps:"12-20",targetReps:15,rest:60,wt:50,note:"Use a comfortable grip and range; stop below shoulder height",vid:"https://www.muscleandstrength.com/exercises/cable-upright-row.html",src:"M&S"}]}
  ]},
  "Upper B": { day:"D3", sections:[
    {name:"Chest",exercises:[{name:"Smith Incline Press",muscles:"Upper Chest",sets:5,reps:"8-12",targetReps:10,rest:150,wt:100,note:"Controlled reps; stop with at least 1–2 RIR",vid:"https://www.muscleandstrength.com/exercises/incline-smith-machine-bench-press.html",src:"M&S"}]},
    {name:"Back",exercises:[{name:"Seated Cable Row (Neutral)",muscles:"Upper Back · Lats",sets:5,reps:"8-12",targetReps:10,rest:150,wt:180,vid:"https://www.muscleandstrength.com/exercises/seated-row.html",src:"M&S"}]},
    {name:"Shoulders",exercises:[
      {name:"Cable Cross-Body Lateral",muscles:"Side Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:10,vid:"https://www.muscleandstrength.com/exercises/one-arm-cable-lateral-raise.html",src:"M&S"},
      {name:"Cable Rear Delt Fly",muscles:"Rear Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:5,note:"Build clean reps before increasing the stack",vid:"https://www.muscleandstrength.com/exercises/standing-cable-flys.html",src:"M&S"}]},
    {name:"Arms",exercises:[
      {name:"Cable Bayesian Curl",muscles:"Biceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:27.5,vid:"https://barbend.com/bayesian-curl/",src:"BarBend"},
      {name:"Cable Pushdown (Bar)",muscles:"Triceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:75,vid:"https://www.muscleandstrength.com/exercises/tricep-extension.html",src:"M&S"}]}
  ]},
  "Lower B": { day:"D4", sections:[
    {name:"Quads",exercises:[{name:"Smith Back Squat",muscles:"Quads · Glutes",sets:2,reps:"8-10",targetReps:8,rest:150,wt:120,rirCap:3,noAutoLoadIncrease:true,note:"Optional and symptom-limited. Use a comfortable range; stop if pain increases during the set or afterward. No forced depth.",vid:"https://www.muscleandstrength.com/exercises/smith-machine-squat.html",src:"M&S"}]},
    {name:"Calves",exercises:[{name:"Smith Deficit Calf Raise",muscles:"Calves",sets:4,reps:"10-20",targetReps:15,rest:60,wt:140,vid:"https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html",src:"M&S"}]},
    {name:"Hamstrings + Glutes",exercises:[
      {name:"Barbell RDL",muscles:"Hamstrings · Glutes",sets:3,reps:"8-12",targetReps:10,rest:150,wt:130,vid:"https://www.youtube.com/watch?v=_oyxCn2iSjU",src:"YouTube"},
      {name:"Smith Hip Thrust",muscles:"Glutes",sets:3,reps:"8-12",targetReps:10,rest:120,wt:140,vid:"https://www.muscleandstrength.com/exercises/barbell-hip-thrust.html",src:"M&S"}]},
    {name:"Core + Delts",exercises:[
      {name:"Hanging Straight-Leg Raise",muscles:"Abs",sets:3,reps:"8-15",targetReps:10,rest:60,wt:null,bodyweight:true,vid:"https://www.muscleandstrength.com/exercises/hanging-leg-raise.html",src:"M&S"},
      {name:"Cable Upright Row",muscles:"Side Delts · Traps",sets:3,reps:"12-20",targetReps:15,rest:60,wt:50,note:"Use a comfortable grip and range; stop below shoulder height",vid:"https://www.muscleandstrength.com/exercises/cable-upright-row.html",src:"M&S"}]}
  ]}
};

const MESO6_WEEKS = [
  {rir:"3–4 RIR",note:"W1 · Establish repeatable loads and knee tolerance",smith:0,cable:0,iso:0,deload:false},
  {rir:"3 RIR",note:"W2 · Add reps first; load only when performance supports it",smith:2.5,cable:2.5,iso:0,deload:false},
  {rir:"2–3 RIR",note:"W3 · Progress stable lifts; keep knee-sensitive work conservative",smith:5,cable:2.5,iso:2.5,deload:false},
  {rir:"1–2 RIR",note:"W4 · Final accumulation week; productive effort, no forced failure or 0–1 RIR work",smith:5,cable:5,iso:2.5,deload:false}
];

// Deload only has 1 "week" — no progression
const DELOAD_WEEKS = [
  { rir: "4+ RIR", note: "DELOAD · 2 sets · 50% weight · learn Meso 1 moves · prep for Apr 13", smith: 0, cable: 0, iso: 0, deload: true },
];

// All mesocycles
// Sculpted Strength W9 deload uses Meso 1 exercises at 50% weight, 2 sets
const SCULPTED_DELOAD_WEEKS = [
  { rir: "4+ RIR", note: "W9 DELOAD · 2 sets · 50% weight · learn Meso 1 moves", smith: 0, cable: 0, iso: 0, deload: true, preDeloaded: true },
];


const MESO7_ROUTINES = {
  "Upper A": { day:"D1", sections:[
    {name:"Chest",exercises:[{name:"Smith Flat Bench Press",muscles:"Chest",sets:5,reps:"8-12",targetReps:10,rest:150,wt:125,vid:"https://www.muscleandstrength.com/exercises/smith-machine-bench-press.html",src:"M&S"}]},
    {name:"Back",exercises:[{name:"Cable Lat Pulldown (Close)",muscles:"Lats",sets:5,reps:"8-12",targetReps:10,rest:150,wt:190,vid:"https://www.muscleandstrength.com/exercises/close-grip-pull-down.html",src:"M&S"}]},
    {name:"Shoulders",exercises:[
      {name:"DB Lateral Raise",muscles:"Side Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:12.5,vid:"https://www.youtube.com/watch?v=4hTUCDUQaNA",src:"YouTube"},
      {name:"Cable Face Pull (Rope)",muscles:"Rear Delts · Upper Back",sets:4,reps:"12-20",targetReps:15,rest:60,wt:75,vid:"https://www.muscleandstrength.com/exercises/cable-face-pull",src:"M&S"}]},
    {name:"Arms",exercises:[
      {name:"Cable EZ Bar Curl",muscles:"Biceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:55,vid:"https://www.muscleandstrength.com/exercises/cable-curl.html",src:"M&S"},
      {name:"Cable OH Tricep Extension",muscles:"Triceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:47.5,vid:"https://www.muscleandstrength.com/exercises/standing-low-pulley-overhead-tricep-extension-(rope-extension).html",src:"M&S"}]}
  ]},
  "Lower A": { day:"D2", sections:[
    {name:"Hamstrings + Glutes",exercises:[
      {name:"Smith Stiff-Leg Deadlift",muscles:"Hamstrings · Glutes",sets:3,reps:"8-12",targetReps:10,rest:150,wt:150,vid:"https://www.muscleandstrength.com/exercises/smith-machine-stiff-leg-deadlift.html",src:"M&S"},
      {name:"Smith Hip Thrust",muscles:"Glutes",sets:3,reps:"8-12",targetReps:10,rest:120,wt:150,vid:"https://www.muscleandstrength.com/exercises/barbell-hip-thrust.html",src:"M&S"}]},
    {name:"Calves",exercises:[{name:"Smith Deficit Calf Raise",muscles:"Calves",sets:3,reps:"10-20",targetReps:15,rest:60,wt:140,noAutoLoadIncrease:true,note:"Keep only if pain-free and not worse later or the next morning",vid:"https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html",src:"M&S"}]},
    {name:"Core + Delts",exercises:[
      {name:"Cable Crunch (Kneeling)",muscles:"Abs",sets:3,reps:"15-25",targetReps:20,rest:60,wt:90,vid:"https://www.muscleandstrength.com/exercises/cable-crunch.html",src:"M&S"},
      {name:"Cable Upright Row",muscles:"Side Delts · Traps",sets:3,reps:"12-20",targetReps:15,rest:60,wt:52.5,note:"Use a comfortable grip and range; stop below shoulder height",vid:"https://www.muscleandstrength.com/exercises/cable-upright-row.html",src:"M&S"}]}
  ]},
  "Upper B": { day:"D3", sections:[
    {name:"Chest",exercises:[{name:"Smith Incline Press",muscles:"Upper Chest",sets:5,reps:"8-12",targetReps:10,rest:150,wt:105,vid:"https://www.muscleandstrength.com/exercises/incline-smith-machine-bench-press.html",src:"M&S"}]},
    {name:"Back",exercises:[{name:"Seated Cable Row (Neutral)",muscles:"Upper Back · Lats",sets:5,reps:"8-12",targetReps:10,rest:150,wt:185,vid:"https://www.muscleandstrength.com/exercises/seated-row.html",src:"M&S"}]},
    {name:"Shoulders",exercises:[
      {name:"Cable Cross-Body Lateral",muscles:"Side Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:12.5,vid:"https://www.muscleandstrength.com/exercises/one-arm-cable-lateral-raise.html",src:"M&S"},
      {name:"Cable Rear Delt Fly",muscles:"Rear Delts",sets:4,reps:"12-20",targetReps:15,rest:60,wt:7.5,note:"Build clean reps before increasing the stack",vid:"https://www.muscleandstrength.com/exercises/standing-cable-flys.html",src:"M&S"}]},
    {name:"Arms",exercises:[
      {name:"Cable Bayesian Curl",muscles:"Biceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:27.5,vid:"https://barbend.com/bayesian-curl/",src:"BarBend"},
      {name:"Cable Pushdown (Bar)",muscles:"Triceps",sets:4,reps:"10-15",targetReps:12,rest:90,wt:77.5,vid:"https://www.muscleandstrength.com/exercises/tricep-extension.html",src:"M&S"}]}
  ]},
  "Lower B": { day:"D4", sections:[
    {name:"Hamstrings + Glutes",exercises:[
      {name:"Barbell RDL",muscles:"Hamstrings · Glutes",sets:3,reps:"8-12",targetReps:10,rest:150,wt:135,vid:"https://www.youtube.com/watch?v=_oyxCn2iSjU",src:"YouTube"},
      {name:"Cable Glute Kickback",muscles:"Glutes",sets:3,reps:"12-20",targetReps:15,rest:60,wt:15,note:"Start conservatively; use a controlled range and avoid rotating the pelvis.",vid:"https://www.muscleandstrength.com/exercises/cable-glute-kickback.html",src:"M&S"}]},
    {name:"Calves",exercises:[{name:"Smith Deficit Calf Raise",muscles:"Calves",sets:3,reps:"10-20",targetReps:15,rest:60,wt:140,noAutoLoadIncrease:true,note:"Keep only if pain-free and not worse later or the next morning",vid:"https://www.muscleandstrength.com/exercises/smith-machine-calf-raise.html",src:"M&S"}]},
    {name:"Core + Delts",exercises:[
      {name:"Hanging Straight-Leg Raise",muscles:"Abs",sets:3,reps:"8-15",targetReps:10,rest:60,wt:null,bodyweight:true,vid:"https://www.muscleandstrength.com/exercises/hanging-leg-raise.html",src:"M&S"},
      {name:"Cable Upright Row",muscles:"Side Delts · Traps",sets:3,reps:"12-20",targetReps:15,rest:60,wt:50,note:"Use a comfortable grip and range; stop below shoulder height",vid:"https://www.muscleandstrength.com/exercises/cable-upright-row.html",src:"M&S"}]}
  ]}
};
const MESO7_WEEKS = [
  {rir:"3–4 RIR",note:"W1 · Re-establish working loads and confirm knee tolerance",smith:0,cable:0,iso:0,deload:false},
  {rir:"3 RIR",note:"W2 · Add reps first; increase load only when performance supports it",smith:2.5,cable:2.5,iso:0,deload:false},
  {rir:"2–3 RIR",note:"W3 · Progress stable lifts without chasing fatigue",smith:5,cable:2.5,iso:2.5,deload:false},
  {rir:"2 RIR",note:"W4 · Continue controlled progression; no forced reps",smith:5,cable:5,iso:2.5,deload:false},
  {rir:"1–2 RIR",note:"W5 · Final accumulation week; stop short of failure",smith:5,cable:5,iso:2.5,deload:false},
  {rir:"4–5+ RIR",note:"DELOAD · 2 sets per exercise · about 50% recent working load · recover",smith:0,cable:0,iso:0,deload:true}
];

const MESOCYCLES = [
  {
    id: "sculpted-strength",
    name: "Sculpted Strength",
    shortName: "Meso 0",
    startDate: "2026-02-09",
    endDate: "2026-04-12",
    weeks: SCULPTED_DELOAD_WEEKS, // Only W9 deload is active in app (W1-W8 data is in history)
    routines: DELOAD_ROUTINES,
    hideInWorkout: true,
    note: "8 weeks completed (Feb 9 – Apr 4) · W9 Deload (Apr 6–12)",
  },
  {
    id: "rp-meso-1",
    name: "RP Meso 1",
    shortName: "Meso 1",
    startDate: "2026-04-13",
    endDate: "2026-05-25",
    weeks: WEEKS,
    routines: MESO1_ROUTINES,
  },
  {
    id: "rp-meso-2",
    name: "RP Meso 2",
    shortName: "Meso 2",
    startDate: "2026-05-24",
    endDate: "2026-07-12",
    weeks: WEEKS,
    routines: MESO2_ROUTINES,
  },
  {
    id: "rp-meso-3",
    name: "RP Meso 3",
    shortName: "Meso 3",
    startDate: "2026-07-13",
    endDate: "2026-08-24",
    weeks: WEEKS,
    routines: MESO3_ROUTINES,
  },
  {
    id: "rp-meso-4", name: "RP Meso 4", shortName: "Meso 4",
    startDate: "2026-08-24", endDate: "2026-10-11", weeks: WEEKS,
    routines: MESO4_ROUTINES, note: "Completed Oct 11, 2026",
  },
  {
    id: "rp-meso-5", name: "RP Meso 5", shortName: "Meso 5",
    startDate: "2026-10-12", endDate: "2026-11-22", weeks: MESO5_WEEKS,
    routines: MESO5_ROUTINES, note: "Five accumulation weeks plus deload · Oct 12–Nov 22, 2026",
  },
  {
    id: "rp-meso-6", name: "RP Meso 6", shortName: "Meso 6",
    startDate: "2026-11-23", endDate: "2026-12-27", weeks: MESO6_WEEKS,
    routines: MESO6_ROUTINES, note: "Four accumulation weeks · Nov 23–Dec 20 · complete rest Dec 21–27 for Pittsburgh travel · cardio 25–30 min twice weekly",
  },
  {
    id: "rp-meso-7", name: "RP Meso 7", shortName: "Meso 7",
    startDate: "2026-12-28", endDate: "2027-02-07", weeks: MESO7_WEEKS,
    routines: MESO7_ROUTINES, note: "Five accumulation weeks plus deload · Dec 28–Feb 7 · no squats or leg extensions · cardio 3 times weekly",
  },
];

// Auto-select active mesocycle based on today's date
function getActiveMeso(dateStr) {
  for (let i = MESOCYCLES.length - 1; i >= 0; i--) {
    if (dateStr >= MESOCYCLES[i].startDate) return i;
  }
  return 0;
}

// Legacy compat — these get overridden in App based on active meso
let ROUTINES = MESO1_ROUTINES;
const ROUTINE_KEYS = Object.keys(MESO1_ROUTINES);

const fmtRest = s => s >= 60 ? `${Math.floor(s/60)}:${(s%60).toString().padStart(2,'0')}` : `${s}s`;
const fmtTimer = s => `${Math.floor(s/60)}:${(s%60).toString().padStart(2,'0')}`;

function getProgrammedSetCount(ex, weekData, weekIndex) {
  if (!ex) return 0;
  if (weekData?.deload) return 2;
  const addedSets = ex.addSets
    ? Object.entries(ex.addSets).reduce(
        (sum, [weekNumber, count]) => sum + (parseInt(weekNumber, 10) <= weekIndex + 1 ? count : 0),
        0
      )
    : 0;
  return ex.sets + addedSets;
}

// Local date in YYYY-MM-DD format (not UTC, so it doesn't shift at midnight UTC)
const localDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};

const BAND_COLORS = { Green: "#22c55e", Purple: "#a78bfa", Black: "#888", Red: "#ff5c5c", None: "#00e5a0" };

const SetRow = React.memo(function SetRow({ setNum, isLastSet, targetReps, targetWt, lastWeight, lastReps, isBW, bands, onLog, onDelete, onRir, logged }) {
  // Local state ONLY used when actively editing or entering new data
  const initWt = lastWeight != null ? lastWeight.toString() : (targetWt?.toString() || (isBW ? "0" : ""));
  const [editReps, setEditReps] = useState(targetReps || "");
  const [editWt, setEditWt] = useState(initWt);
  const [band, setBand] = useState(bands ? bands[0] : null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showRirPicker, setShowRirPicker] = useState(false);
  const isDone = logged != null && !editing;
  const previousLoggedRef = useRef(logged != null);
  // Timer logging bypasses the SetRow handlers. Detect a newly completed final
  // set here so its RIR prompt appears after that set is actually logged.
  useEffect(() => {
    const hasLogged = logged != null;
    if (!previousLoggedRef.current && hasLogged && isLastSet && logged.rir == null) {
      setShowRirPicker(true);
    }
    previousLoggedRef.current = hasLogged;
  }, [logged, isLastSet]);
  const userEditedReps = useRef(false);
  const userEditedWt = useRef(false);

  // Sync presets when smart targets resolve asynchronously after the DB call.
  // Guard with userEdited refs so manual input is never clobbered.
  useEffect(() => {
    if (!isDone && !editing && !userEditedReps.current) {
      setEditReps(targetReps || "");
    }
  }, [targetReps]);

  // Only sync weight for the first set (lastWeight null = no cascade yet).
  // For set 2+ the cascade from the previous logged set takes priority.
  useEffect(() => {
    if (!isDone && !editing && !userEditedWt.current && lastWeight == null) {
      setEditWt(targetWt?.toString() || (isBW ? "0" : ""));
    }
  }, [targetWt, lastWeight, isBW, isDone, editing]);

  // Display values: show logged data when done, local state when editing/entering
  const reps = isDone ? logged.reps.toString() : editReps;
  const wt = isDone ? logged.wt.toString() : editWt;

  // When entering edit mode, populate from logged data
  const startEdit = () => {
    if (logged) {
      setEditReps(logged.reps.toString());
      setEditWt(logged.wt.toString());
      if (logged.band) setBand(logged.band);
    }
    setEditing(true);
  };

  // When lastWeight changes from a previous set, update the input for unlogged sets
  useEffect(() => {
    if (!logged && !editing && !userEditedWt.current && lastWeight != null && !isBW) {
      setEditWt(lastWeight.toString());
    }
  }, [lastWeight]);

  // When lastReps changes from a previous set, cascade to unlogged sets
  useEffect(() => {
    if (!logged && !editing && lastReps != null && !userEditedReps.current) {
      setEditReps(lastReps.toString());
    }
  }, [lastReps]);

  const handleLog = async () => {
    if (saving) return;
    const reps = parseInt(editReps, 10);
    const weight = isBW ? 0 : parseFloat(editWt);
    if (!Number.isInteger(reps) || reps <= 0 || (!isBW && (!editWt || !Number.isFinite(weight) || weight < 0))) return;
    const data = { reps, wt: weight, targetReps: parseInt(targetReps, 10) || null };
    if (band) data.band = band;
    // Preserve an already-recorded RIR when editing a completed final set.
    if (logged?.rir != null) data.rir = logged.rir;
    setSaving(true);
    try {
      const saved = await onLog(setNum, data);
      if (!saved) return;
      setEditing(false);
      if (isLastSet && data.rir == null) setShowRirPicker(true);
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (e) => {
    e.stopPropagation();
    startEdit();
  };

  const handleDelete = async (e) => {
    e.stopPropagation();
    if (saving) return;
    setSaving(true);
    try {
      const deleted = await onDelete(setNum);
      if (deleted === false) return;
      userEditedReps.current = false;
      userEditedWt.current = false;
      setEditReps(targetReps || "");
      setEditWt(targetWt?.toString() || (isBW ? "0" : ""));
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const handleQuickLog = async (e) => {
    e.stopPropagation();
    if (isDone || saving) return;
    const r = editReps || targetReps;
    const weightInput = editWt || targetWt;
    const w = isBW ? 0 : parseFloat(weightInput);
    const reps = parseInt(r, 10);
    if (!Number.isInteger(reps) || reps <= 0 || (!isBW && (!weightInput || !Number.isFinite(w) || w < 0))) return;
    const data = { reps, wt: w, targetReps: parseInt(targetReps, 10) || null };
    if (band) data.band = band;
    setSaving(true);
    try {
      const saved = await onLog(setNum, data);
      if (!saved) return;
      setEditing(false);
      if (isLastSet) setShowRirPicker(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: showRirPicker ? 2 : 4 }}>
      <div onClick={handleQuickLog} style={{ width: 28, height: 28, borderRadius: "50%", background: isDone ? C.grn : C.c2, border: `1px solid ${isDone ? C.grn : C.bdr}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, color: isDone ? C.bg : C.mut, cursor: saving ? "wait" : "pointer", opacity: saving ? 0.55 : 1, flexShrink: 0 }}>
        {isDone ? "✓" : setNum}
      </div>
      {isDone ? (
        <>
          <div style={{ fontSize: 14, fontFamily: "monospace", fontWeight: 700, color: C.txt, flex: 1 }}>
            <span style={{ color: C.blu }}>{logged.reps}</span>
            <span style={{ color: C.mut }}> × </span>
            <span style={{ color: C.gld }}>{isBW ? "BW" : logged.wt}</span>
            {!isBW && <span style={{ color: C.mut, fontSize: 9 }}> lb</span>}
            {logged.band && <span style={{ fontSize: 9, color: BAND_COLORS[logged.band] || C.mut, marginLeft: 4, fontWeight: 600 }}>{logged.band} band</span>}
            {logged.rir != null && <span style={{ fontSize: 9, color: C.pur, fontWeight: 700, marginLeft: 6 }}>{logged.rir}RIR</span>}
          </div>
          <button onClick={handleEdit} style={{ padding: "3px 8px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: C.c2, color: C.mut, fontSize: 10, cursor: "pointer" }}>Edit</button>
          <button onClick={handleDelete} style={{ padding: "3px 8px", borderRadius: 5, border: `1px solid ${C.red}22`, background: C.red + "11", color: C.red, fontSize: 10, cursor: "pointer" }}>✕</button>
        </>
      ) : (
        <>
          <input type="number" inputMode="numeric" placeholder={targetReps} value={editReps}
            onChange={e => { userEditedReps.current = true; setEditReps(e.target.value); }}
            onFocus={e => e.target.select()}
            style={{ width: 48, padding: "5px 4px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: C.c2, color: C.txt, fontSize: 13, textAlign: "center" }}
          />
          <span style={{ fontSize: 9, color: C.mut }}>reps</span>
          {isBW && <span style={{ fontSize: 12, color: C.teal, fontWeight: 600, marginLeft: 4 }}>BW</span>}
          {bands && (
            <select value={band || bands[0]} onChange={e => setBand(e.target.value)}
              style={{ padding: "4px 2px", borderRadius: 5, border: `1px solid ${BAND_COLORS[band] || C.bdr}44`, background: C.c2, color: BAND_COLORS[band] || C.txt, fontSize: 10, fontWeight: 600 }}>
              {bands.map(b => <option key={b} value={b}>{b === "None" ? "No band" : b}</option>)}
            </select>
          )}
          {!isBW && (
            <>
              <span style={{ fontSize: 12, color: C.mut }}>×</span>
              <input type="number" inputMode="decimal" placeholder={targetWt || "wt"} value={editWt}
                onChange={e => { userEditedWt.current = true; setEditWt(e.target.value); }}
                onFocus={e => e.target.select()}
                style={{ width: 56, padding: "5px 4px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: C.c2, color: C.txt, fontSize: 13, textAlign: "center" }}
              />
              <span style={{ fontSize: 9, color: C.mut }}>lb</span>
            </>
          )}
          {editReps && (isBW || editWt) && (
            <button onClick={handleLog} disabled={saving} style={{ padding: "4px 10px", borderRadius: 6, border: "none", background: C.grn, color: C.bg, fontSize: 11, fontWeight: 700, cursor: saving ? "wait" : "pointer", opacity: saving ? 0.6 : 1 }}>
              {editing ? "Save" : "Log"}
            </button>
          )}
          {editing && (
            <button onClick={() => setEditing(false)} style={{ padding: "3px 8px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: C.c2, color: C.mut, fontSize: 10, cursor: "pointer" }}>Cancel</button>
          )}
        </>
      )}
    </div>
    {showRirPicker && (
      <div style={{ display: "flex", alignItems: "center", gap: 4, marginLeft: 34, marginBottom: 6 }}>
        <span style={{ fontSize: 9, color: C.mut, marginRight: 2 }}>RIR:</span>
        {[0, 1, 2, 3, "4+"].map(r => (
          <button key={r} onClick={async () => { if (onRir) { const saved = await onRir(setNum, typeof r === "string" ? 4 : r); if (!saved) return; } setShowRirPicker(false); }}
            style={{ width: 30, height: 24, borderRadius: 5, border: `1px solid ${C.pur}55`, background: C.pur + "22", color: C.pur, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
            {r}
          </button>
        ))}
        <button onClick={() => setShowRirPicker(false)} style={{ padding: "2px 6px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 10, cursor: "pointer" }}>✕</button>
      </div>
    )}
    </>
  );
}, (prev, next) => {
  return prev.setNum === next.setNum
    && prev.isLastSet === next.isLastSet
    && prev.targetWt === next.targetWt
    && prev.targetReps === next.targetReps
    && prev.isBW === next.isBW
    && prev.logged?.reps === next.logged?.reps
    && prev.logged?.wt === next.logged?.wt
    && prev.logged?.band === next.logged?.band
    && prev.logged?.rir === next.logged?.rir
    && prev.lastWeight === next.lastWeight
    && prev.lastReps === next.lastReps
    && (prev.logged == null) === (next.logged == null);
});

function RestTimer({ seconds, exName, setNum, totalSets, onDone, nextSetInfo, onLogFromTimer }) {
  const [elapsed, setElapsed] = useState(0);
  const [expanded, setExpanded] = useState(true);
  const startTimeRef = useRef(Date.now());
  const ref = useRef(null);
  const warnedRef = useRef(false);
  const alertedRef = useRef(false);
  const autoAdvancedRef = useRef(false);
  const [showNextSet, setShowNextSet] = useState(false);
  const [savingNextSet, setSavingNextSet] = useState(false);
  const [nextSetError, setNextSetError] = useState("");
  const [logReps, setLogReps] = useState("");
  const [logWt, setLogWt] = useState("");
  const touchStartY = useRef(null);


  // Issue #1: Schedule notification for background alert
  const notifRef = useRef(null);
  useEffect(() => {
    notifRef.current = scheduleTimerNotification(seconds, exName);
    return () => cancelTimerNotification(notifRef.current);
  }, []);

  useEffect(() => {
    // Use real timestamps so backgrounding doesn't break the timer
    ref.current = setInterval(() => {
      const realElapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
      setElapsed(realElapsed);
    }, 500); // Check every 500ms for faster catch-up after background
    return () => clearInterval(ref.current);
  }, []);

  // 10-second warning ding
  useEffect(() => {
    const remaining = seconds - elapsed;
    if (remaining <= 10 && remaining > 0 && !warnedRef.current) {
      warnedRef.current = true;
      playWarningSound();
      // Issue #3: Auto-expand so Next Set button is tappable
      if (!expanded) setExpanded(true);
    }
  }, [elapsed, seconds, expanded]);

  // Time's up chime
  useEffect(() => {
    if (elapsed >= seconds && !alertedRef.current) {
      alertedRef.current = true;
      playRestBeep();
    }
    // Show next set card after timer completes
    if (elapsed >= seconds && !autoAdvancedRef.current) {
      autoAdvancedRef.current = true;
      clearInterval(ref.current);
      if (nextSetInfo && onLogFromTimer) {
        setLogReps(nextSetInfo.targetReps || "");
        setLogWt(nextSetInfo.targetWt?.toString() || "");
        setShowNextSet(true);
      } else {
        onDone();
      }
    }
  }, [elapsed, seconds, nextSetInfo, onLogFromTimer, onDone]);

  const remaining = Math.max(seconds - elapsed, 0);
  const isOver = elapsed >= seconds;
  const overBy = elapsed - seconds;
  const pct = Math.min(elapsed / seconds, 1);
  const accent = isOver ? C.grn : C.pur;

  // Swipe/drag handling
  const onTouchStart = (e) => { touchStartY.current = e.touches[0].clientY; };
  const onTouchEnd = (e) => {
    if (touchStartY.current === null) return;
    const diff = e.changedTouches[0].clientY - touchStartY.current;
    if (diff > 50) setExpanded(true);   // swipe down = expand
    if (diff < -50) setExpanded(false);  // swipe up = collapse
    touchStartY.current = null;
  };

  // NEXT SET CARD — shown after rest timer completes
  if (showNextSet && nextSetInfo) {
    const nsi = nextSetInfo;
    const submitNextSet = async (data) => {
      if (savingNextSet) return;
      setSavingNextSet(true);
      setNextSetError("");
      try {
        const saved = await onLogFromTimer(nsi.exName, nsi.nextSetNum, data, nsi);
        if (!saved) {
          setNextSetError("This set was not saved. Check your connection and try again.");
          return;
        }
        setShowNextSet(false);
      } catch (error) {
        console.error("Next-set save failed:", error);
        setNextSetError("This set was not saved. Check your connection and try again.");
      } finally {
        setSavingNextSet(false);
      }
    };
    return (
      <div
        onTouchStart={e => { touchStartY.current = e.touches[0].clientY; }}
        onTouchEnd={e => {
          if (touchStartY.current !== null) {
            const dy = touchStartY.current - e.changedTouches[0].clientY;
            if (dy > 60) { onDone(); } // Swipe up > 60px = dismiss
            touchStartY.current = null;
          }
        }}
        style={{ position: "fixed", inset: 0, background: C.bg, zIndex: 1000, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ width: 40, height: 4, borderRadius: 2, background: C.bdr, marginBottom: 16 }}></div>
        <div style={{ fontSize: 12, color: C.grn, marginBottom: 4, textTransform: "uppercase", letterSpacing: 1, fontWeight: 700 }}>Next Set</div>
        <div style={{ fontSize: 20, color: C.txt, fontWeight: 800, marginBottom: 6 }}>{nsi.exName}</div>
        <div style={{ fontSize: 12, color: C.mut, marginBottom: 20 }}>{nsi.muscles}</div>

        <div style={{ fontSize: 14, color: C.pur, marginBottom: 20, fontWeight: 600 }}>
          Set {nsi.nextSetNum} of {nsi.totalSets}
        </div>
        {nextSetError && <div role="alert" style={{ color: C.red, fontSize: 11, marginBottom: 12, textAlign: "center" }}>{nextSetError}</div>}

        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 24 }}>
          <div>
            <div style={{ fontSize: 10, color: C.mut, textAlign: "center", marginBottom: 4 }}>REPS</div>
            <input type="number" inputMode="numeric" value={logReps} onChange={e => setLogReps(e.target.value)}
              onFocus={e => e.target.select()}
              style={{ width: 64, padding: "10px", borderRadius: 10, border: `1px solid ${C.bdr}`, background: C.c2, color: C.txt, fontSize: 20, textAlign: "center", fontWeight: 700 }} />
          </div>
          <div style={{ fontSize: 20, color: C.mut, marginTop: 16 }}>×</div>
          {nsi.isBW ? (
            <div style={{ fontSize: 20, color: C.teal, fontWeight: 700, marginTop: 16 }}>BW</div>
          ) : (
            <div>
              <div style={{ fontSize: 10, color: C.mut, textAlign: "center", marginBottom: 4 }}>WEIGHT</div>
              <input type="number" inputMode="decimal" value={logWt} onChange={e => setLogWt(e.target.value)}
                onFocus={e => e.target.select()}
                style={{ width: 80, padding: "10px", borderRadius: 10, border: `1px solid ${C.bdr}`, background: C.c2, color: C.txt, fontSize: 20, textAlign: "center", fontWeight: 700 }} />
              <div style={{ fontSize: 10, color: C.mut, textAlign: "center", marginTop: 2 }}>lb</div>
            </div>
          )}
        </div>

        {nsi.nextSetNum === nsi.totalSets ? (
          <>
            <div style={{ fontSize: 10, color: C.mut, marginBottom: 8, textAlign: "center", letterSpacing: 0.5 }}>REPS IN RESERVE — tap to log final set</div>
            <div style={{ display: "flex", gap: 8, marginBottom: 16, width: "100%" }}>
              {[0, 1, 2, 3, "4+"].map(r => {
                const rirVal = typeof r === "string" ? 4 : r;
                return (
                  <button key={r} disabled={savingNextSet} onClick={() => {
                      const reps = parseInt(logReps, 10); const w = nsi.isBW ? 0 : parseFloat(logWt);
                      if (Number.isInteger(reps) && reps > 0 && (nsi.isBW || (Number.isFinite(w) && w >= 0))) submitNextSet({ reps, wt: w, rir: rirVal, targetReps: parseInt(nsi.targetReps, 10) || null });
                    }}
                    style={{ flex: 1, padding: "18px 0", borderRadius: 14, border: `1px solid ${C.pur}55`, background: C.pur + "22", color: C.pur, fontSize: 20, fontWeight: 800, cursor: savingNextSet ? "wait" : "pointer", opacity: savingNextSet ? 0.55 : 1 }}>
                    {r}
                  </button>
                );
              })}
            </div>
            <button disabled={savingNextSet} onClick={() => {
                const r = parseInt(logReps, 10); const w = nsi.isBW ? 0 : parseFloat(logWt);
                if (Number.isInteger(r) && r > 0 && (nsi.isBW || (Number.isFinite(w) && w >= 0))) submitNextSet({ reps: r, wt: w, targetReps: parseInt(nsi.targetReps, 10) || null });
              }}
              style={{ padding: "10px 32px", borderRadius: 10, border: `1px solid ${C.grn}44`, background: C.grn + "11", color: C.grn, fontSize: 12, fontWeight: 700, cursor: savingNextSet ? "wait" : "pointer", opacity: savingNextSet ? 0.55 : 1, marginBottom: 8 }}>
              Log without RIR ✓
            </button>
          </>
        ) : (
          <button disabled={savingNextSet} onClick={() => {
              const r = parseInt(logReps, 10); const w = nsi.isBW ? 0 : parseFloat(logWt);
              if (Number.isInteger(r) && r > 0 && (nsi.isBW || (Number.isFinite(w) && w >= 0))) submitNextSet({ reps: r, wt: w, targetReps: parseInt(nsi.targetReps, 10) || null });
            }}
            style={{ padding: "16px 60px", borderRadius: 14, border: "none", background: C.grn, color: C.bg, fontSize: 16, fontWeight: 800, cursor: savingNextSet ? "wait" : "pointer", opacity: savingNextSet ? 0.55 : 1, marginBottom: 12 }}>
            Log Set {nsi.nextSetNum} ✓
          </button>
        )}
        <button onClick={() => onDone()}
          style={{ padding: "8px 20px", borderRadius: 8, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 11, cursor: "pointer" }}>
          Skip — log manually
        </button>
      </div>
    );
  }

  if (expanded) {
    // FULL SCREEN MODE
    return (
      <div onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}
        style={{ position: "fixed", inset: 0, background: C.bg, zIndex: 1000, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24 }}>
        {/* Swipe hint */}
        <div onClick={() => setExpanded(false)}
          style={{ position: "absolute", top: 12, width: 40, height: 4, borderRadius: 2, background: C.mut + "44", cursor: "pointer" }} />

        <div style={{ fontSize: 12, color: C.mut, marginBottom: 4, textTransform: "uppercase", letterSpacing: 1 }}>Rest Timer</div>
        <div style={{ fontSize: 16, color: C.txt, fontWeight: 600, marginBottom: 20 }}>{exName}</div>

        {/* Big progress ring */}
        <div style={{ position: "relative", marginBottom: 20 }}>
          <svg width="200" height="200" style={{ transform: "rotate(-90deg)" }}>
            <circle cx="100" cy="100" r="88" fill="none" stroke={C.bdr} strokeWidth="6" />
            <circle cx="100" cy="100" r="88" fill="none" stroke={accent} strokeWidth="6"
              strokeDasharray={`${pct * 553} 553`} strokeLinecap="round" />
          </svg>
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
            <div style={{ fontSize: 64, fontWeight: 800, fontFamily: "monospace", color: isOver ? C.grn : C.txt, lineHeight: 1 }}>
              {isOver ? "+" + fmtTimer(overBy) : fmtTimer(remaining)}
            </div>
            <div style={{ fontSize: 12, color: isOver ? C.grn : C.mut, fontWeight: 600, marginTop: 4 }}>
              {isOver ? "GO — you're rested" : `${fmtTimer(elapsed)} / ${fmtRest(seconds)}`}
            </div>
          </div>
        </div>

        <div style={{ fontSize: 12, color: C.mut, marginBottom: 24 }}>
          Set {setNum} of {totalSets} complete
          {setNum < totalSets && <span style={{ color: C.blu }}> — Set {setNum + 1} next</span>}
          {setNum >= totalSets && <span style={{ color: C.grn }}> — Exercise done!</span>}
        </div>

        <button onClick={() => { clearInterval(ref.current); onDone(); }}
          style={{ padding: "16px 60px", borderRadius: 14, border: "none", background: accent, color: C.bg, fontSize: 16, fontWeight: 800, cursor: "pointer" }}>
          {setNum < totalSets ? "Next Set →" : "Done ✓"}
        </button>
        <button onClick={() => setExpanded(false)}
          style={{ marginTop: 12, padding: "8px 20px", borderRadius: 8, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 11, cursor: "pointer" }}>
          Minimize
        </button>
      </div>
    );
  }

  // COMPACT BAR MODE
  return (
    <div onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}
      style={{ position: "fixed", top: 0, left: 0, right: 0, zIndex: 1000, background: isOver ? C.grn + "18" : C.card, borderBottom: `2px solid ${accent}`, padding: "8px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}>
      {/* Swipe hint */}
      <div style={{ position: "absolute", bottom: -8, left: "50%", transform: "translateX(-50%)", width: 30, height: 3, borderRadius: 2, background: C.mut + "44" }} />
      <div style={{ display: "flex", alignItems: "center", gap: 12, flex: 1, minWidth: 0, cursor: "pointer" }}
        onClick={() => setExpanded(true)}>
        <div style={{ fontSize: 28, fontWeight: 800, fontFamily: "monospace", color: isOver ? C.grn : C.txt, lineHeight: 1, flexShrink: 0 }}>
          {isOver ? "+" + fmtTimer(overBy) : fmtTimer(remaining)}
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 11, color: isOver ? C.grn : C.txt, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {isOver ? "GO — you're rested" : exName}
          </div>
          <div style={{ fontSize: 9, color: C.mut }}>
            Set {setNum}/{totalSets} · {isOver ? "rest complete" : `${fmtTimer(elapsed)} / ${fmtRest(seconds)}`}
          </div>
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
        <svg width="32" height="32" style={{ transform: "rotate(-90deg)" }}>
          <circle cx="16" cy="16" r="13" fill="none" stroke={C.bdr} strokeWidth="3" />
          <circle cx="16" cy="16" r="13" fill="none" stroke={accent} strokeWidth="3"
            strokeDasharray={`${pct * 81.7} 81.7`} strokeLinecap="round" />
        </svg>
        <button onClick={() => { clearInterval(ref.current); onDone(); }}
          style={{ padding: "5px 14px", borderRadius: 6, border: "none", background: accent, color: C.bg, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
          {isOver ? "Done ✓" : "Skip"}
        </button>
      </div>
    </div>
  );
}

function saveSessionPerformance(allSets, sessionKey, weekNumber, rir, mesoPrefix, skippedExercises = {}) {
  if (!mesoPrefix) return;
  const perfKey = 'training-hub-perf-' + mesoPrefix.replace(/\s+/g, '-');
  let perf = {};
  try { perf = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
  Object.entries(allSets).forEach(([key, sets]) => {
    if (!key.startsWith(sessionKey + '|')) return;
    const exName = key.slice(sessionKey.length + 1);
    // A skipped exercise must not feed partial sets into future load recommendations.
    if (skippedExercises[`${sessionKey}|${exName}`]) return;
    const setArr = Object.values(sets);
    if (setArr.length === 0) return;
    const avgWt = setArr.reduce((a, s) => a + (parseFloat(s.wt) || 0), 0) / setArr.length;
    const avgReps = setArr.reduce((a, s) => a + (parseInt(s.reps) || 0), 0) / setArr.length;
    // Excluding the last set — used for calibration exercises whose last set goes to failure
    const nonLast = setArr.length > 1 ? setArr.slice(0, -1) : setArr;
    const avgWtX = nonLast.reduce((a, s) => a + (parseFloat(s.wt) || 0), 0) / nonLast.length;
    const avgRepsX = nonLast.reduce((a, s) => a + (parseInt(s.reps) || 0), 0) / nonLast.length;
    // Use last set's RIR — the only set performed under full accumulated fatigue
    const setsWithRir = setArr.filter(s => s.rir != null);
    const lastRir = setsWithRir.length > 0 ? setsWithRir[setsWithRir.length - 1].rir : null;
    const targets = setArr.map(s => Number(s.targetReps)).filter(n => Number.isFinite(n) && n > 0);
    const targetReps = targets.length ? Math.round(targets.reduce((a, b) => a + b, 0) / targets.length) : null;
    const setReps = setArr.map(s => Number.parseInt(s.reps, 10));
    const setRirs = setArr.map(s => s.rir == null || s.rir === "" ? null : Number(s.rir));
    const entry = { avgWt, avgReps, avgWtX, avgRepsX, setReps, setRirs, targetReps, weekNumber, rir, avgRir: lastRir, sessionKey };
    const previous = perf[exName] || {};
    const history = Array.isArray(previous.history) ? previous.history : (
      previous.weekNumber != null ? [{
        avgWt: previous.avgWt, avgReps: previous.avgReps, avgWtX: previous.avgWtX,
        avgRepsX: previous.avgRepsX, setReps: previous.setReps, setRirs: previous.setRirs, targetReps: previous.targetReps, weekNumber: previous.weekNumber,
        rir: previous.rir, avgRir: previous.avgRir, sessionKey: previous.sessionKey,
      }] : []
    );
    const nextHistory = [...history.filter(item => {
      if (item.sessionKey && sessionKey) return item.sessionKey !== sessionKey;
      return Number(item.weekNumber) !== Number(weekNumber);
    }), entry]
      .sort((a, b) => (Number(a.weekNumber) - Number(b.weekNumber)) ||
        String(a.sessionKey || "").localeCompare(String(b.sessionKey || "")))
      .slice(-12);
    perf[exName] = { ...entry, history: nextHistory };
  });
  try { localStorage.setItem(perfKey, JSON.stringify(perf)); } catch(e) {}
}

const EMPTY_LOGGED_SETS = Object.freeze({});

const ExerciseCard = React.memo(function ExerciseCard({ ex, week, weeksConfig, sessionKey, loggedSets, setAllSets, onStartRest, onSave, onSync, onDeleteFromDb, mesoPrefix, isLastExercise, skipped, onToggleSkip }) {
  const [expanded, setExpanded] = useState(false);
  const exKey = `${sessionKey}|${ex.name}`;
  const logged = loggedSets || EMPTY_LOGGED_SETS;
  const numDone = Object.keys(logged).length;
  const wkData = (weeksConfig || WEEKS)[week];
  const totalSets = getProgrammedSetCount(ex, wkData, week);
  const addedSets = wkData.deload ? 0 : totalSets - ex.sets;
  const allDone = skipped || numDone >= totalSets;
  const calibrationActive = !!ex.calibration && !wkData.deload
    && (!ex.calibrationWeeks || ex.calibrationWeeks.includes(week + 1));

  const exCat = getExCategory(ex.name, ex.rest);
  const weeklyAdd = wkData[exCat]; // smith, cable, or iso
  // Use the actual equipment increment for every recommendation and rounding path.
  const minStep = getExerciseLoadStep(ex);

  // For deload: use actual W5 performance × 0.5 rather than programmed base × 0.5
  const deloadActualTarget = useMemo(() => {
    if (!wkData.deload || wkData.preDeloaded) return null;
    const perfKey = 'training-hub-perf-' + mesoPrefix.replace(/\s+/g, '-');
    let perf = {};
    try { perf = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
    const last = perf[ex.name];
    if (!last || last.avgWt == null) return null;
    // DBs round DOWN on deload — 50% of 15 is 7.5, and the rack's next plate down is 5
    const dlRound = ex.name.startsWith("DB ") ? Math.floor : Math.round;
    return dlRound(last.avgWt * 0.5 / minStep) * minStep;
  }, [ex.name, mesoPrefix, wkData.deload, wkData.preDeloaded, minStep]);

  const baseTarget = ex.wt
    ? wkData.deload
      ? (wkData.preDeloaded ? ex.wt : (deloadActualTarget ?? Math.round(ex.wt * 0.5 / minStep) * minStep))
      : mesoPrefix === "Meso 7"
        ? Math.round(ex.wt / minStep) * minStep
        : Math.round((ex.wt + weeklyAdd) / minStep) * minStep
    : null;

  // Delegate progression to the shared recommendation function.
  function computeAdjustment(avgWt, avgReps, lastWk, lastRir, lastAvgRir, perfRecord) {
    const record = { ...(perfRecord || {}), avgWt, avgReps, weekNumber: lastWk, rir: lastRir, avgRir: lastAvgRir };
    const r = getExerciseLoadRecommendation(ex, record, week + 1, wkData, mesoPrefix, minStep, baseTarget);
    return { smartTarget: r.smartTarget, progressNote: r.note, smartTargetReps: r.smartTargetReps };
  }

  // Rehydrate per-set reps for performance records created before setReps was added.
  // Older localStorage summaries otherwise mask the richer set-level data already in Supabase.
  const [historyRefresh, setHistoryRefresh] = useState(0);
  useEffect(() => {
    if (!ex.wt || wkData.deload) return;
    const perfKey = 'training-hub-perf-' + mesoPrefix.replace(/\s+/g, '-');
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
    const current = stored[ex.name];
    if (!current || Array.isArray(current.setReps)) return;
    let cancelled = false;
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    db.getLastSessionForExercise(ex.name, tomorrow, mesoPrefix).then(last => {
      if (cancelled || !last || !Array.isArray(last.sets) || !last.sets.length) return;
      const setReps = [...last.sets]
        .sort((a, b) => Number(a.set_number) - Number(b.set_number))
        .map(s => Number.parseInt(s.reps, 10))
        .filter(n => Number.isFinite(n) && n > 0);
      if (!setReps.length) return;
      let latest = {};
      try { latest = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
      const record = latest[ex.name];
      if (!record || Array.isArray(record.setReps)) return;
      record.setReps = setReps;
      if (Array.isArray(record.history)) {
        const targetIndex = record.history.findIndex(h => Number(h.weekNumber) === Number(record.weekNumber));
        if (targetIndex >= 0 && !Array.isArray(record.history[targetIndex].setReps)) {
          record.history[targetIndex] = { ...record.history[targetIndex], setReps };
        }
      }
      try {
        localStorage.setItem(perfKey, JSON.stringify(latest));
        setHistoryRefresh(v => v + 1);
      } catch(e) {}
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [ex.name, ex.wt, week, mesoPrefix, wkData.deload]);

  // Fast path: read from localStorage (written at session finish)
  const lsResult = useMemo(() => {
    if (!ex.wt || wkData.deload) return null;
    const perfKey = 'training-hub-perf-' + mesoPrefix.replace(/\s+/g, '-');
    let perf = {};
    try { perf = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
    const last = perf[ex.name];
    if (!last || last.avgWt == null) return null;
    if (ex.calibration && last.avgWtX != null) {
      // Calibration exercise: judge progression on the non-failure sets, ignore the failure set's RIR
      return computeAdjustment(last.avgWtX, last.avgRepsX, last.weekNumber || 0, last.rir || "", null, last);
    }
    return computeAdjustment(last.avgWt, last.avgReps, last.weekNumber || 0, last.rir || "", last.avgRir ?? null, last);
  }, [ex.name, ex.wt, ex.reps, ex.calibration, week, mesoPrefix, baseTarget, weeklyAdd, minStep, wkData.deload, historyRefresh]);

  // Async DB fallback: only fires when localStorage has no data for this exercise
  const [dbResult, setDbResult] = useState(null);
  useEffect(() => {
    if (!ex.wt || wkData.deload) return;
    const perfKey = 'training-hub-perf-' + mesoPrefix.replace(/\s+/g, '-');
    let perf = {};
    try { perf = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
    if (perf[ex.name]) { setDbResult(null); return; } // localStorage has it — no DB needed
    setDbResult(null);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    db.getLastSessionForExercise(ex.name, tomorrow, mesoPrefix).then(last => {
      if (!last || !last.sets || last.sets.length === 0) return;
      const useSets = (ex.calibration && last.sets.length > 1) ? last.sets.slice(0, -1) : last.sets;
      const avgWt = useSets.reduce((a, s) => a + Number(s.weight || 0), 0) / useSets.length;
      const avgReps = useSets.reduce((a, s) => a + Number(s.reps || 0), 0) / useSets.length;
      const setReps = useSets.map(s => Number.parseInt(s.reps, 10)).filter(Number.isFinite);
      const lastWk = last.weekNumber || 0;
      const lastRir = last.rir || "";
      const actualRir = ex.calibration ? null : (last.actualRir ?? null);
      // Cache in localStorage so future loads are instant
      try {
        const stored = JSON.parse(localStorage.getItem(perfKey) || '{}');
        stored[ex.name] = { avgWt, avgReps, setReps, weekNumber: lastWk, rir: lastRir, avgRir: actualRir };
        localStorage.setItem(perfKey, JSON.stringify(stored));
      } catch(e) {}
      setDbResult(computeAdjustment(avgWt, avgReps, lastWk, lastRir, actualRir, { avgWt, avgReps, setReps, weekNumber: lastWk, rir: lastRir, avgRir: actualRir }));
    }).catch(() => {});
  }, [ex.name, week]);

  const merged = lsResult || dbResult || {};
  const smartTarget = merged.smartTarget || null;
  const progressNote = merged.progressNote || null;
  const smartTargetReps = merged.smartTargetReps || null;

  const targetWt = smartTarget || baseTarget;

  const logSet = async (setNum, data) => {
    // Keep the set visibly unlogged and do not start its timer until Supabase confirms.
    try {
      const saved = await onSync(ex.name, setNum, data.reps, data.wt, data.band, data.rir ?? null, ex.muscles);
      if (!saved) return false;
      setAllSets(prev => {
        const prevEx = prev[exKey] || {};
        return { ...prev, [exKey]: { ...prevEx, [setNum]: data } };
      });
      const isLastSet = setNum >= totalSets;
      if (!(isLastExercise && isLastSet)) {
        onStartRest(wkData.deload ? Math.min(ex.rest, 75) : ex.rest, ex.name, setNum, totalSets);
      }
      return true;
    } catch (error) {
      console.error("Set logging failed:", error);
      return false;
    }
  };

  const deleteSet = async (setNum) => {
    // Confirm the database deletion before removing the set from the visible workout.
    // If it fails, keep the set available so the user can retry rather than getting
    // stuck with a hidden failed deletion that blocks session completion.
    if (onDeleteFromDb) {
      const deleted = await onDeleteFromDb(ex.name, setNum);
      if (deleted === null) return false;
    }
    setAllSets(prev => {
      const prevEx = { ...(prev[exKey] || {}) };
      delete prevEx[setNum];
      return { ...prev, [exKey]: prevEx };
    });
    return true;
  };

  const handleRir = async (setNum, rir) => {
    const currentSet = logged[setNum];
    if (!currentSet) return false;
    const saved = await onSync(ex.name, setNum, currentSet.reps, currentSet.wt, currentSet.band, rir, ex.muscles);
    if (!saved) return false;
    setAllSets(prev => {
      const prevEx = prev[exKey] || {};
      const prevSet = prevEx[setNum];
      if (!prevSet) return prev;
      return { ...prev, [exKey]: { ...prevEx, [setNum]: { ...prevSet, rir } } };
    });
    return true;
  };

  return (
    <div style={{ background: C.card, borderRadius: 12, padding: 12, marginBottom: 8, border: `1px solid ${allDone ? C.grn + "33" : C.bdr}`, opacity: skipped ? 0.72 : 1 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", cursor: "pointer" }}
        onClick={() => setExpanded(!expanded)}>
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: allDone ? C.grn : C.txt }}>
              {expanded ? "▾" : "▸"} {ex.name} {skipped ? <span style={{ fontSize: 10, color: C.org }}>— skipped</span> : allDone && <span style={{ fontSize: 10, color: C.grn }}>✓</span>}
            </div>
          </div>
          <div style={{ fontSize: 10, color: C.mut, marginTop: 1, marginLeft: 16 }}>{ex.muscles}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {!expanded && (
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 12, fontFamily: "monospace", fontWeight: 700 }}>
                <span style={{ color: C.grn }}>{totalSets}</span>
                <span style={{ color: C.mut }}>×</span>
                <span style={{ color: C.blu }}>{ex.reps}</span>
                {targetWt && <span style={{ color: C.gld, marginLeft: 4 }}>@{targetWt}</span>}
              </div>
              <div style={{ fontSize: 9, color: C.mut }}>{numDone}/{totalSets} logged</div>
            </div>
          )}
          <button onClick={e => { e.stopPropagation(); onToggleSkip(exKey); }} style={{ borderRadius: 6, padding: "4px 7px", fontSize: 9, fontWeight: 700, cursor: "pointer", border: `1px solid ${skipped ? C.org + "55" : C.bdr}`, background: skipped ? C.org + "15" : "transparent", color: skipped ? C.org : C.mut }}>{skipped ? "Undo skip" : "Skip"}</button>
          <a href={ex.vid} target="_blank" rel="noopener" onClick={e => e.stopPropagation()}
            style={{ display: "inline-flex", alignItems: "center", gap: 3, background: C.teal + "15", border: `1px solid ${C.teal}33`, borderRadius: 6, padding: "3px 7px", fontSize: 9, color: C.teal, textDecoration: "none", fontWeight: 600 }}>
            ▶ {ex.src}
          </a>
        </div>
      </div>

      {expanded && !skipped && (
        <div onClick={e => e.stopPropagation()}>
          <div style={{ fontSize: 11, color: C.pur, padding: "5px 7px", background: C.pur + "11", borderRadius: 6, marginTop: 8, marginBottom: 8 }}>
            {wkData.rir} · {wkData.note}
          </div>
          
          <div style={{ display: "flex", gap: 12, marginBottom: 4, fontSize: 10 }}>
            <span style={{ color: C.mut }}>Target: <span style={{ color: C.grn, fontWeight: 600 }}>{totalSets}×{ex.reps}</span></span>
            <span style={{ color: C.mut }}>Rest: <span style={{ color: C.pur, fontWeight: 600 }}>{fmtRest(wkData.deload ? Math.min(ex.rest, 75) : ex.rest)}</span></span>
            {targetWt && <span style={{ color: C.mut }}>Wt: <span style={{ color: smartTarget ? C.org : C.gld, fontWeight: 600 }}>{targetWt} lb{smartTarget ? " *" : ""}</span></span>}
          </div>
          {progressNote && (
            <div style={{ fontSize: 10, color: C.org, padding: "3px 7px", background: C.org + "11", borderRadius: 5, marginBottom: 8 }}>
              {progressNote}
            </div>
          )}
          {ex.note && (
            <div style={{ fontSize: 10, color: C.red, padding: "3px 7px", background: C.red + "11", borderRadius: 5, marginBottom: 8, fontWeight: 600 }}>
              ⚠ {ex.note}
            </div>
          )}
          {calibrationActive && (
            <div style={{ fontSize: 10, color: C.teal, padding: "3px 7px", background: C.teal + "11", borderRadius: 5, marginBottom: 8 }}>
              📊 Last set to actual failure — {ex.calibrationWeeks ? `W${ex.calibrationWeeks.join("/W")} ` : "weekly "}RIR calibration set
            </div>
          )}
          {addedSets > 0 && (
            <div style={{ fontSize: 10, color: C.grn, padding: "3px 7px", background: C.grn + "11", borderRadius: 5, marginBottom: 8 }}>
              ＋ {addedSets} set{addedSets > 1 ? "s" : ""} added from W{Object.keys(ex.addSets).map(Number).sort((a, b) => a - b)[0]} — {ex.sets} → {totalSets}
            </div>
          )}

          {Array.from({ length: totalSets }, (_, i) => {
            const setNum = i + 1;
            // Each unlogged set inherits the most recently logged preceding set.
            // Derive from state rather than mutable refs so React.memo and reloads
            // cannot leave later set inputs stale after a manual first-set change.
            const priorSet = Object.entries(logged)
              .filter(([n]) => Number(n) < setNum)
              .sort((a, b) => Number(a[0]) - Number(b[0]))
              .at(-1)?.[1] || null;
            return <SetRow key={i} setNum={setNum} isLastSet={setNum === totalSets} targetReps={smartTargetReps != null ? String(smartTargetReps) : (mesoPrefix === "Meso 5" ? String(getMeso5TargetReps(ex)) : ((mesoPrefix === "Meso 6" || mesoPrefix === "Meso 7") && ex.targetReps != null ? String(ex.targetReps) : ex.reps.split("-").at(-1)))} targetWt={targetWt} lastWeight={priorSet?.wt ?? null} lastReps={priorSet?.reps ?? null} isBW={!!ex.bodyweight} bands={ex.bands} logged={logged[setNum]} onLog={logSet} onDelete={deleteSet} onRir={handleRir} />;
          })}
        </div>
      )}
    </div>
  );
});

// ============================================================
// HISTORY VIEW
// ============================================================
function HistoryView({ active = false }) {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editFields, setEditFields] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [editingSetId, setEditingSetId] = useState(null);
  const [editSetFields, setEditSetFields] = useState({ reps: '', weight: '' });
  const [addingSet, setAddingSet] = useState(null); // { sessionId, exName, muscles, nextNum }
  const [addSetFields, setAddSetFields] = useState({ reps: '', weight: '' });
  const [addingExercise, setAddingExercise] = useState(null); // { sessionId, exName, muscles }
  const [addExFields, setAddExFields] = useState({ reps: '', weight: '' });
  const [historyError, setHistoryError] = useState("");

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setHistoryError("");
    db.getRecentSessions(200)
      .then(data => {
        if (!cancelled) setSessions(data.filter(s => s.sets && s.sets.length > 0));
      })
      .catch(error => {
        console.error("Workout history load failed:", error);
        if (!cancelled) setHistoryError(`Could not load workout history: ${error?.message || String(error)}`);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [active]);

  if (loading) return <div style={{ padding: 40, textAlign: "center", color: C.mut, fontSize: 12 }}>Loading history...</div>;
  if (sessions.length === 0 && !historyError) return <div style={{ padding: 40, textAlign: "center", color: C.mut, fontSize: 12 }}>No past workouts yet.</div>;

  // Group sets by exercise for a session
  const groupSets = (sets) => {
    const byExercise = {};
    (sets || []).forEach(s => {
      const name = s.exercises?.name || 'Unknown';
      if (!byExercise[name]) byExercise[name] = { name, muscles: s.exercises?.muscles || '', sets: [], firstTime: s.created_at };
      byExercise[name].sets.push(s);
      // Track earliest timestamp for ordering
      if (s.created_at < byExercise[name].firstTime) byExercise[name].firstTime = s.created_at;
    });
    // Sort sets within each exercise by set_number
    Object.values(byExercise).forEach(ex => ex.sets.sort((a, b) => a.set_number - b.set_number));
    // Sort exercises by the order they were performed (first set timestamp)
    return Object.values(byExercise).sort((a, b) => (a.firstTime || '').localeCompare(b.firstTime || ''));
  };

  // Parse routine into { name, detail } for display
  // Format: main line = program name, second line = Day Mon DD · W# / D#
  const getRoutineInfo = (notes, date) => {
    if (!notes) return { name: 'Workout', detail: '' };
    const dateStr = date ? fmtDate(date) : '';

    // New format: "Meso 0-W1D1-Upper A" or "Meso 1-W2D3-Upper B"
    const mesoMatch = notes.match(/^(Meso \d+)-W(\d+)D(\d)/);
    if (mesoMatch) return { name: mesoMatch[1], detail: `${dateStr} · W${mesoMatch[2]} / D${mesoMatch[3]}` };

    // Legacy: "W1-Upper A" (old format before meso tag)
    const legacyW = notes.match(/^W(\d+)-(Upper|Lower)\s+([AB])/);
    if (legacyW) {
      const dayMap = { "Upper A": 1, "Lower A": 2, "Upper B": 3, "Lower B": 4 };
      const d = dayMap[`${legacyW[2]} ${legacyW[3]}`] || 1;
      return { name: 'Meso 0', detail: `${dateStr} · W${legacyW[1]} / D${d}` };
    }

    // Sculpted Strength: "SC-W3D2 | Sculpted Strength | W3D2"
    const scMatch = notes.match(/SC-W(\d+)D(\d)/);
    if (scMatch) return { name: 'Sculpted Strength', detail: `${dateStr} · W${scMatch[1]} / D${scMatch[2]}` };

    // Starting Strength: "SS-W1D1 | Starting Strength | W1D1"
    const ssMatch = notes.match(/SS-W(\d+)D(\d)/);
    if (ssMatch) return { name: 'Starting Strength', detail: `${dateStr} · W${ssMatch[1]} / D${ssMatch[2]}` };

    // Natural Strength: "NS-W1D1"
    const nsMatch = notes.match(/NS-W(\d+)D(\d)/);
    if (nsMatch) return { name: 'Natural Strength', detail: `${dateStr} · W${nsMatch[1]} / D${nsMatch[2]}` };

    if (notes.includes('Natural')) return { name: 'Natural Strength', detail: dateStr };
    return { name: notes.split('|')[0]?.trim() || 'Workout', detail: dateStr };
  };

  const fmtDate = (d) => {
    const dt = new Date(d + 'T12:00:00');
    const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${days[dt.getDay()]} ${months[dt.getMonth()]} ${dt.getDate()}`;
  };

  // All exercises from all mesocycles, deduplicated and sorted
  const allProgrammedExercises = (() => {
    const seen = new Set();
    const result = [];
    Object.values(MESOCYCLES).forEach(meso => {
      Object.values(meso.routines || {}).forEach(r => {
        (r.sections || []).forEach(sec => {
          (sec.exercises || []).forEach(ex => {
            if (!seen.has(ex.name)) { seen.add(ex.name); result.push({ name: ex.name, muscles: ex.muscles || '' }); }
          });
        });
      });
    });
    return result.sort((a, b) => a.name.localeCompare(b.name));
  })();

  return (
    <div>
      {historyError && <div role="alert" style={{ padding: "8px 10px", marginBottom: 8, borderRadius: 7, background: C.red + "12", border: `1px solid ${C.red}44`, color: C.red, fontSize: 11 }}>{historyError}</div>}
      {sessions.map(session => {
        const isExpanded = expandedId === session.id;
        const exercises = groupSets(session.sets);
        const totalSets = session.sets?.length || 0;
        const { name: routineName, detail: routineDetail } = getRoutineInfo(session.notes, session.date);
        const totalVolume = (session.sets || []).reduce((a, s) => a + (s.reps * s.weight), 0);

        return (
          <div key={session.id} style={{ background: C.card, borderRadius: 10, marginBottom: 6, border: `1px solid ${C.bdr}`, overflow: "hidden" }}>
            {/* Session header — tap to expand */}
            <div onClick={() => setExpandedId(isExpanded ? null : session.id)}
              style={{ padding: "10px 12px", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: C.txt }}>
                  {isExpanded ? "▾" : "▸"} {routineName}
                </div>
                <div style={{ fontSize: 10, color: C.mut, marginTop: 2, marginLeft: 16 }}>
                  {routineDetail || fmtDate(session.date)}
                  {session.duration_minutes ? <span> · {session.duration_minutes} min</span> : null}
                  {session.rir ? <span> · {session.rir}</span> : null}
                </div>
              </div>
              <div style={{ textAlign: "right", flexShrink: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: C.blu }}>{totalSets} sets</div>
                <div style={{ fontSize: 9, color: C.mut }}>{exercises.length} exercises</div>
              </div>
            </div>

            {/* Expanded detail */}
            {isExpanded && (
              <div style={{ padding: "0 12px 12px", borderTop: `1px solid ${C.bdr}` }}>
                {session.status === 'completed' && (
                  <div style={{ fontSize: 9, color: C.grn, padding: "6px 0 4px", fontWeight: 600 }}>✓ Completed</div>
                )}
                {exercises.map((ex, i) => (
                  <div key={i} style={{ marginTop: 8 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: C.txt }}>{ex.name}</div>
                    <div style={{ fontSize: 9, color: C.mut, marginBottom: 4 }}>{ex.muscles}</div>
                    {ex.sets.map(s => {
                      const isEditingSet = editingSetId === s.id;
                      return (
                        <div key={s.id || j} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 2, paddingLeft: 8 }}>
                          <div style={{ width: 20, height: 20, borderRadius: "50%", background: C.grn + "22", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 9, fontWeight: 700, color: C.grn, flexShrink: 0 }}>
                            {s.set_number}
                          </div>
                          {isEditingSet ? (
                            <>
                              <input type="number" inputMode="numeric" value={editSetFields.reps}
                                onChange={e => setEditSetFields(f => ({...f, reps: e.target.value}))}
                                onFocus={e => e.target.select()}
                                style={{ width: 36, padding: "3px", borderRadius: 4, border: `1px solid ${C.bdr}`, background: C.c2, color: C.txt, fontSize: 11, textAlign: "center" }} />
                              <span style={{ color: C.mut, fontSize: 11 }}>×</span>
                              <input type="number" inputMode="decimal" value={editSetFields.weight}
                                onChange={e => setEditSetFields(f => ({...f, weight: e.target.value}))}
                                onFocus={e => e.target.select()}
                                style={{ width: 44, padding: "3px", borderRadius: 4, border: `1px solid ${C.bdr}`, background: C.c2, color: C.txt, fontSize: 11, textAlign: "center" }} />
                              <button onClick={async () => {
                                  const reps = parseInt(editSetFields.reps, 10);
                                  const weight = parseFloat(editSetFields.weight);
                                  if (!Number.isInteger(reps) || reps <= 0 || !Number.isFinite(weight) || weight < 0) {
                                    setHistoryError("Enter valid reps and a non-negative weight before saving.");
                                    return;
                                  }
                                  const updates = { reps, weight };
                                  try {
                                    await db.updateSetById(s.id, updates);
                                    setSessions(prev => prev.map(sess => sess.id === session.id
                                      ? { ...sess, sets: sess.sets.map(x => x.id === s.id ? {...x, ...updates} : x) }
                                      : sess));
                                    setEditingSetId(null);
                                    setHistoryError("");
                                  } catch (error) {
                                    console.error("Historical set update failed:", error);
                                    setHistoryError(`Set edit was not saved: ${error?.message || String(error)}`);
                                  }
                                }}
                                style={{ padding: "2px 8px", borderRadius: 4, border: "none", background: C.grn, color: C.bg, fontSize: 9, fontWeight: 700, cursor: "pointer" }}>
                                ✓
                              </button>
                              <button onClick={() => setEditingSetId(null)}
                                style={{ padding: "2px 6px", borderRadius: 4, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 9, cursor: "pointer" }}>
                                ✕
                              </button>
                            </>
                          ) : (
                            <>
                              <div style={{ fontSize: 13, fontFamily: "monospace", fontWeight: 700, flex: 1 }}>
                                <span style={{ color: C.blu }}>{s.reps}</span>
                                <span style={{ color: C.mut }}> × </span>
                                <span style={{ color: C.gld }}>{s.weight === 0 && ["Chin-Ups (Wide Overhand)","Hanging Knee Raise"].includes(s.exercises?.name) ? "BW" : s.weight}</span>
                                {s.weight > 0 && <span style={{ color: C.mut, fontSize: 9 }}> lb</span>}
                                {s.notes && s.notes.startsWith('band:') && (
                                  <span style={{ fontSize: 9, color: BAND_COLORS[s.notes.replace('band:','')] || C.mut, marginLeft: 4, fontWeight: 600 }}>
                                    {s.notes.replace('band:','')}
                                  </span>
                                )}
                              </div>
                              <button onClick={() => { setEditingSetId(s.id); setEditSetFields({ reps: s.reps.toString(), weight: (s.weight === 0 && !["Chin-Ups (Wide Overhand)","Hanging Knee Raise"].includes(s.exercises?.name)) ? '' : s.weight.toString() }); }}
                                style={{ padding: "2px 6px", borderRadius: 4, border: `1px solid ${C.bdr}`, background: C.c2, color: C.mut, fontSize: 9, cursor: "pointer" }}>
                                Edit
                              </button>
                              <button onClick={async () => {
                                  try {
                                    await db.deleteSetById(s.id);
                                    setSessions(prev => prev.map(sess => sess.id === session.id
                                      ? { ...sess, sets: sess.sets.filter(x => x.id !== s.id) }
                                      : sess));
                                    setHistoryError("");
                                  } catch (error) {
                                    console.error("Historical set deletion failed:", error);
                                    setHistoryError(`Set deletion failed: ${error?.message || String(error)}`);
                                  }
                                }}
                                style={{ padding: "2px 6px", borderRadius: 4, border: `1px solid ${C.red}33`, background: C.red + "11", color: C.red, fontSize: 9, cursor: "pointer" }}>
                                ✕
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })}
                    {addingSet && addingSet.sessionId === session.id && addingSet.exName === ex.name ? (
                      <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4, paddingLeft: 8 }}>
                        <input type="number" inputMode="numeric" placeholder="reps" value={addSetFields.reps}
                          onChange={e => setAddSetFields(f => ({...f, reps: e.target.value}))}
                          onFocus={e => e.target.select()}
                          style={{ width: 38, padding: "3px", borderRadius: 4, border: `1px solid ${C.grn}55`, background: C.c2, color: C.txt, fontSize: 11, textAlign: "center" }} />
                        <span style={{ color: C.mut, fontSize: 11 }}>×</span>
                        <input type="number" inputMode="decimal" placeholder="lb" value={addSetFields.weight}
                          onChange={e => setAddSetFields(f => ({...f, weight: e.target.value}))}
                          onFocus={e => e.target.select()}
                          style={{ width: 46, padding: "3px", borderRadius: 4, border: `1px solid ${C.grn}55`, background: C.c2, color: C.txt, fontSize: 11, textAlign: "center" }} />
                        <button onClick={async () => {
                            const reps = parseInt(addSetFields.reps);
                            const weight = parseFloat(addSetFields.weight) || 0;
                            if (!reps) return;
                            try {
                              await db.logSet(session.id, ex.name, addingSet.nextNum, reps, weight, null, null, ex.muscles);
                              const { data: fresh, error: refreshError } = await supabase.from('sets').select('*, exercises(name, muscles, muscle_group, cable_ratio)').eq('session_id', session.id).order('set_number', { ascending: true });
                              if (refreshError) throw refreshError;
                              setSessions(prev => prev.map(sess => sess.id === session.id ? { ...sess, sets: fresh || sess.sets } : sess));
                              setAddingSet(null);
                              setAddSetFields({ reps: '', weight: '' });
                              setHistoryError("");
                            } catch (error) {
                              console.error("Historical set addition failed:", error);
                              setHistoryError(`Set was not fully added: ${error?.message || String(error)}. Refresh history before retrying to avoid duplicates.`);
                            }
                          }}
                          style={{ padding: "2px 8px", borderRadius: 4, border: "none", background: C.grn, color: C.bg, fontSize: 9, fontWeight: 700, cursor: "pointer" }}>
                          ✓
                        </button>
                        <button onClick={() => { setAddingSet(null); setAddSetFields({ reps: '', weight: '' }); }}
                          style={{ padding: "2px 6px", borderRadius: 4, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 9, cursor: "pointer" }}>
                          ✕
                        </button>
                      </div>
                    ) : (
                      <button onClick={() => { setAddingSet({ sessionId: session.id, exName: ex.name, muscles: ex.muscles, nextNum: getNextHistorySetNumber(ex.sets) }); setAddSetFields({ reps: '', weight: '' }); }}
                        style={{ marginTop: 4, marginLeft: 8, padding: "2px 10px", borderRadius: 4, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 9, cursor: "pointer" }}>
                        + set
                      </button>
                    )}
                  </div>
                ))}
                {/* Add a missing exercise to this session */}
                {addingExercise && addingExercise.sessionId === session.id ? (
                  <div style={{ marginTop: 10, background: C.c2, borderRadius: 8, padding: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: C.txt, marginBottom: 8 }}>Add Exercise</div>
                    <select value={addingExercise.exName}
                      onChange={e => {
                        const found = allProgrammedExercises.find(ex => ex.name === e.target.value);
                        setAddingExercise(prev => ({ ...prev, exName: e.target.value, muscles: found?.muscles || '' }));
                      }}
                      style={{ width: "100%", padding: "6px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: C.card, color: C.txt, fontSize: 12, marginBottom: 8 }}>
                      <option value="">— pick an exercise —</option>
                      {allProgrammedExercises.map(ex => <option key={ex.name} value={ex.name}>{ex.name}</option>)}
                    </select>
                    {addingExercise.exName && (
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input type="number" inputMode="numeric" placeholder="reps" value={addExFields.reps}
                          onChange={e => setAddExFields(f => ({...f, reps: e.target.value}))}
                          onFocus={e => e.target.select()}
                          style={{ width: 48, padding: "4px", borderRadius: 5, border: `1px solid ${C.grn}55`, background: C.card, color: C.txt, fontSize: 12, textAlign: "center" }} />
                        <span style={{ color: C.mut }}>×</span>
                        <input type="number" inputMode="decimal" placeholder="lb" value={addExFields.weight}
                          onChange={e => setAddExFields(f => ({...f, weight: e.target.value}))}
                          onFocus={e => e.target.select()}
                          style={{ width: 56, padding: "4px", borderRadius: 5, border: `1px solid ${C.grn}55`, background: C.card, color: C.txt, fontSize: 12, textAlign: "center" }} />
                        <span style={{ color: C.mut, fontSize: 10 }}>lb</span>
                        <button onClick={async () => {
                            const reps = parseInt(addExFields.reps);
                            const weight = parseFloat(addExFields.weight) || 0;
                            if (!reps) return;
                            const existingSetsForEx = (session.sets || []).filter(s => s.exercises?.name === addingExercise.exName);
                            const nextSetNum = existingSetsForEx.length > 0 ? Math.max(...existingSetsForEx.map(s => s.set_number)) + 1 : 1;
                            try {
                              await db.logSet(session.id, addingExercise.exName, nextSetNum, reps, weight, null, null, addingExercise.muscles);
                              const { data: fresh, error: refreshError } = await supabase.from('sets').select('*, exercises(name, muscles, muscle_group, cable_ratio)').eq('session_id', session.id).order('set_number', { ascending: true });
                              if (refreshError) throw refreshError;
                              setSessions(prev => prev.map(s => s.id === session.id ? { ...s, sets: fresh || s.sets } : s));
                              setAddingExercise(null); setAddExFields({ reps: '', weight: '' });
                              setHistoryError("");
                            } catch (error) {
                              console.error("Historical exercise addition failed:", error);
                              setHistoryError(`Exercise set was not fully added: ${error?.message || String(error)}. Refresh history before retrying to avoid duplicates.`);
                            }
                          }}
                          style={{ padding: "4px 12px", borderRadius: 5, border: "none", background: C.grn, color: C.bg, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
                          ✓ Add
                        </button>
                        <button onClick={() => { setAddingExercise(null); setAddExFields({ reps: '', weight: '' }); }}
                          style={{ padding: "4px 8px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 10, cursor: "pointer" }}>
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <button onClick={() => { setAddingExercise({ sessionId: session.id, exName: '', muscles: '' }); setAddExFields({ reps: '', weight: '' }); }}
                    style={{ marginTop: 10, padding: "4px 12px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 10, cursor: "pointer" }}>
                    + add exercise
                  </button>
                )}

                {totalVolume > 0 && (
                  <div style={{ marginTop: 10, padding: "6px 8px", background: C.c2, borderRadius: 6, fontSize: 10, color: C.mut, display: "flex", justifyContent: "space-between" }}>
                    <span>Total volume: <span style={{ color: C.gld, fontWeight: 600 }}>{totalVolume.toLocaleString()} lb</span></span>
                    <span>{totalSets} sets across {exercises.length} exercises</span>
                  </div>
                )}

                {/* Edit session / Delete */}
                {editingId === session.id ? (
                  <div style={{ marginTop: 10, background: C.c2, borderRadius: 8, padding: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: C.txt, marginBottom: 8 }}>Edit Session</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 10, color: C.mut, width: 55 }}>Date:</span>
                        <input type="date" value={editFields.date || ''} onChange={e => setEditFields(f => ({...f, date: e.target.value}))}
                          style={{ flex: 1, padding: "4px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: C.card, color: C.txt, fontSize: 11 }} />
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 10, color: C.mut, width: 55 }}>Duration:</span>
                        <input type="number" inputMode="numeric" value={editFields.duration || ''} onChange={e => setEditFields(f => ({...f, duration: e.target.value}))}
                          onFocus={e => e.target.select()}
                          style={{ width: 50, padding: "4px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: C.card, color: C.txt, fontSize: 11, textAlign: "center" }} />
                        <span style={{ fontSize: 10, color: C.mut }}>min</span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 10, color: C.mut, width: 55 }}>Week:</span>
                        <input type="number" inputMode="numeric" value={editFields.week || ''} onChange={e => setEditFields(f => ({...f, week: e.target.value}))}
                          onFocus={e => e.target.select()}
                          style={{ width: 40, padding: "4px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: C.card, color: C.txt, fontSize: 11, textAlign: "center" }} />
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 10, color: C.mut, width: 55 }}>RIR:</span>
                        <input type="text" value={editFields.rir || ''} onChange={e => setEditFields(f => ({...f, rir: e.target.value}))}
                          style={{ flex: 1, padding: "4px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: C.card, color: C.txt, fontSize: 11 }} />
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 10, color: C.mut, width: 55 }}>Status:</span>
                        <select value={editFields.status || 'completed'} onChange={e => setEditFields(f => ({...f, status: e.target.value}))}
                          style={{ flex: 1, padding: "4px", borderRadius: 5, border: `1px solid ${C.bdr}`, background: C.card, color: C.txt, fontSize: 11 }}>
                          <option value="completed">Completed</option>
                          <option value="in_progress">In Progress</option>
                          <option value="partial">Partial</option>
                          <option value="skipped">Skipped</option>
                        </select>
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                      <button onClick={async () => {
                          const updates = {};
                          if (editFields.date) updates.date = editFields.date;
                          if (editFields.duration) updates.duration_minutes = parseInt(editFields.duration);
                          if (editFields.week) updates.week_number = parseInt(editFields.week);
                          if (editFields.rir) updates.rir = editFields.rir;
                          if (editFields.status) updates.status = editFields.status;
                          try {
                            await db.updateSession(session.id, updates);
                            setSessions(prev => prev.map(s => s.id === session.id ? { ...s, ...updates } : s));
                            setEditingId(null);
                            setHistoryError("");
                          } catch (error) {
                            console.error("Historical session update failed:", error);
                            setHistoryError(`Session changes were not saved: ${error?.message || String(error)}`);
                          }
                        }}
                        style={{ padding: "5px 14px", borderRadius: 6, border: "none", background: C.grn, color: C.bg, fontSize: 10, fontWeight: 700, cursor: "pointer" }}>
                        Save
                      </button>
                      <button onClick={() => setEditingId(null)}
                        style={{ padding: "5px 10px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 10, cursor: "pointer" }}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ marginTop: 10, display: "flex", gap: 6 }}>
                    <button onClick={() => {
                        setEditingId(session.id);
                        setEditFields({
                          date: session.date || '',
                          duration: session.duration_minutes?.toString() || '',
                          week: session.week_number?.toString() || '',
                          rir: session.rir || '',
                          status: session.status || 'completed',
                        });
                      }}
                      style={{ padding: "5px 12px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: C.c2, color: C.mut, fontSize: 10, cursor: "pointer" }}>
                      Edit Session
                    </button>
                    {confirmDeleteId === session.id ? (
                      <>
                        <span style={{ fontSize: 10, color: C.red, alignSelf: "center" }}>Delete?</span>
                        <button onClick={async () => {
                            try {
                              await db.deleteSession(session.id);
                              setSessions(prev => prev.filter(s => s.id !== session.id));
                              setConfirmDeleteId(null);
                              setExpandedId(null);
                              setHistoryError("");
                            } catch (error) {
                              console.error("Historical session deletion failed:", error);
                              setHistoryError(`Session deletion failed: ${error?.message || String(error)}`);
                            }
                          }}
                          style={{ padding: "5px 12px", borderRadius: 6, border: "none", background: C.red, color: "#fff", fontSize: 10, fontWeight: 700, cursor: "pointer" }}>
                          Yes
                        </button>
                        <button onClick={() => setConfirmDeleteId(null)}
                          style={{ padding: "5px 8px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 10, cursor: "pointer" }}>
                          No
                        </button>
                      </>
                    ) : (
                      <button onClick={() => setConfirmDeleteId(session.id)}
                        style={{ padding: "5px 12px", borderRadius: 6, border: `1px solid ${C.red}33`, background: C.red + "11", color: C.red, fontSize: 10, cursor: "pointer" }}>
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}


function WarmupTimer() {
  const [minutes, setMinutes] = useState(5);
  const [remaining, setRemaining] = useState(5 * 60);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const endAtRef = useRef(null);
  const countUpStartedAtRef = useRef(null);
  const alertedRef = useRef(false);
  useEffect(() => {
    if (!running) return undefined;
    const interval = setInterval(() => {
      const next = Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000));
      setRemaining(next);
      if (next === 0) {
        setRunning(false);
        setDone(true);
        setCollapsed(true);
        if (!alertedRef.current) { alertedRef.current = true; playRestBeep(); }
      }
    }, 250);
    return () => clearInterval(interval);
  }, [running]);
  const adjustMinutes = delta => {
    if (running || done) return;
    const next = Math.max(1, Math.min(15, minutes + delta));
    if (next === minutes) return;
    setMinutes(next);
    setRemaining(next * 60);
  };
  const startOrResume = () => {
    if (done) {
      setRemaining(minutes * 60);
      setDone(false);
      alertedRef.current = false;
      endAtRef.current = Date.now() + minutes * 60000;
      setRunning(true);
      return;
    }
    endAtRef.current = Date.now() + remaining * 1000;
    setRunning(true);
  };
  const pause = () => {
    if (endAtRef.current) setRemaining(Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000)));
    setRunning(false);
  };
  const reset = () => {
    setRunning(false);
    setDone(false);
    setRemaining(minutes * 60);
    endAtRef.current = null;
    alertedRef.current = false;
  };
  const display = value => `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
  if (done && collapsed) return (
    <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", background:C.c2, border:`1px solid ${C.bdr}`, borderRadius:10, padding:"8px 11px", marginBottom:10 }}>
      <div style={{ color:C.grn, fontSize:11, fontWeight:700 }}>✓ Pre-lifting warm-up complete</div>
      <button onClick={() => setCollapsed(false)} style={{ padding:"5px 9px", border:`1px solid ${C.bdr}`, borderRadius:7, background:"transparent", color:C.mut, fontSize:10 }}>Show timer</button>
    </div>
  );
  return (
    <div style={{ background:C.c2, border:`1px solid ${C.bdr}`, borderRadius:10, padding:"9px 11px", marginBottom:10 }}>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:10 }}>
        <div style={{ minWidth:0 }}>
          <div style={{ color:C.txt, fontSize:11, fontWeight:700 }}>Pre-lifting walking warm-up</div>
          <div style={{ color:C.mut, fontSize:9, marginTop:2 }}>Flat treadmill walk · adjustable in 1-minute increments</div>
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:6, flexShrink:0 }}>
          <button onClick={() => adjustMinutes(-1)} disabled={running || done || minutes <= 1} style={{ padding:"5px 8px", border:`1px solid ${C.bdr}`, borderRadius:7, background:"transparent", color:C.txt, fontSize:14, opacity:running || done || minutes <= 1?0.4:1 }}>−</button>
          <div style={{ color:C.teal, fontSize:12, fontWeight:800, minWidth:35, textAlign:"center" }}>{minutes} min</div>
          <button onClick={() => adjustMinutes(1)} disabled={running || done || minutes >= 15} style={{ padding:"5px 8px", border:`1px solid ${C.bdr}`, borderRadius:7, background:"transparent", color:C.txt, fontSize:14, opacity:running || done || minutes >= 15?0.4:1 }}>+</button>
        </div>
      </div>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:8, marginTop:8 }}>
        <div style={{ color:done?C.grn:C.txt, fontSize:20, fontWeight:800, fontVariantNumeric:"tabular-nums", minWidth:54, textAlign:"center" }}>{display(remaining)}</div>
        <button onClick={running?pause:startOrResume} style={{ padding:"6px 12px", border:0, borderRadius:7, background:running?C.org:C.teal, color:C.bg, fontSize:10, fontWeight:800 }}>{running?"Pause":done?"Again":remaining===minutes*60?"Start":"Resume"}</button>
        <button onClick={reset} style={{ padding:"6px 9px", border:`1px solid ${C.bdr}`, borderRadius:7, background:"transparent", color:C.mut, fontSize:10 }}>Reset</button>
      </div>
    </div>
  );
}

function CardioTimer({ recommendedMinutes, onSave }) {
  const [minutes, setMinutes] = useState(recommendedMinutes);
  const [remaining, setRemaining] = useState(recommendedMinutes * 60);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const [countUpSeconds, setCountUpSeconds] = useState(0);
  const [workingDurationSeconds, setWorkingDurationSeconds] = useState(0);
  const [warmup, setWarmup] = useState(false);
  const [warmupComplete, setWarmupComplete] = useState(false);
  const [warmupMinutes] = useState(5);
  const workingSegmentsRef = useRef([]);
  const [distance, setDistance] = useState("");
  const [inclineDraft, setInclineDraft] = useState("0");
  const [activeIncline, setActiveIncline] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const endAtRef = useRef(null);
  const countUpStartedAtRef = useRef(null);
  const alertedRef = useRef(false);
  const activeSegmentRef = useRef(null);
  const segmentsRef = useRef([]);
  const hasStartedRef = useRef(false);
  const initialRecommendedMinutesRef = useRef(recommendedMinutes);
  const [sessionHydrated, setSessionHydrated] = useState(false);
  const CARDIO_SESSION_STORAGE_KEY = "blake-training-hub-active-cardio-session-v1";

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(CARDIO_SESSION_STORAGE_KEY);
      if (raw) {
        const savedSession = JSON.parse(raw);
        if (savedSession && savedSession.version === 1 && savedSession.updatedAt &&
            Date.now() - savedSession.updatedAt < 24 * 60 * 60 * 1000) {
          setMinutes(savedSession.minutes ?? recommendedMinutes);
          setRemaining(savedSession.remaining ?? recommendedMinutes * 60);
          setRunning(Boolean(savedSession.running));
          setDone(Boolean(savedSession.done));
          setCooldown(Boolean(savedSession.cooldown));
          setCountUpSeconds(savedSession.countUpSeconds ?? 0);
          setWorkingDurationSeconds(savedSession.workingDurationSeconds ?? 0);
          setWarmup(Boolean(savedSession.warmup));
          setWarmupComplete(Boolean(savedSession.warmupComplete));
          setDistance(savedSession.distance ?? "");
          setInclineDraft(savedSession.inclineDraft ?? "0");
          setActiveIncline(savedSession.activeIncline ?? 0);
          setSaved(false);
          setSaving(false);
          segmentsRef.current = Array.isArray(savedSession.segments) ? savedSession.segments : [];
          workingSegmentsRef.current = Array.isArray(savedSession.workingSegments) ? savedSession.workingSegments : [];
          activeSegmentRef.current = savedSession.activeSegment ?? null;
          hasStartedRef.current = Boolean(savedSession.hasStarted);
          endAtRef.current = savedSession.endAt ?? null;
          countUpStartedAtRef.current = savedSession.countUpStartedAt ?? null;
          alertedRef.current = Boolean(savedSession.alerted);
        } else {
          window.localStorage.removeItem(CARDIO_SESSION_STORAGE_KEY);
        }
      }
    } catch (error) {
      console.warn("Unable to restore active cardio session:", error);
      try { window.localStorage.removeItem(CARDIO_SESSION_STORAGE_KEY); } catch (_) {}
    }
    setSessionHydrated(true);
  }, []);

  useEffect(() => {
    if (!sessionHydrated) return;
    if (saved) {
      window.localStorage.removeItem(CARDIO_SESSION_STORAGE_KEY);
      return;
    }
    if (!hasStartedRef.current && !done) {
      window.localStorage.removeItem(CARDIO_SESSION_STORAGE_KEY);
      return;
    }
    try {
      window.localStorage.setItem(CARDIO_SESSION_STORAGE_KEY, JSON.stringify({
        version: 1,
        updatedAt: Date.now(),
        minutes, remaining, running, done, cooldown, countUpSeconds,
        workingDurationSeconds, warmup, warmupComplete, distance,
        inclineDraft, activeIncline, hasStarted: hasStartedRef.current,
        endAt: endAtRef.current,
        countUpStartedAt: countUpStartedAtRef.current,
        alerted: alertedRef.current,
        segments: segmentsRef.current,
        workingSegments: workingSegmentsRef.current,
        activeSegment: activeSegmentRef.current
      }));
    } catch (error) {
      console.warn("Unable to persist active cardio session:", error);
    }
  }, [sessionHydrated, minutes, remaining, running, done, cooldown, countUpSeconds,
      workingDurationSeconds, warmup, warmupComplete, distance, inclineDraft, activeIncline, saved]);

  const closeInclineSegment = at => {
    const active = activeSegmentRef.current;
    if (!active) return;
    const durationMs = Math.max(0, at - active.startedAt);
    if (durationMs > 0) {
      const segment = { incline_pct: active.incline, duration_ms: durationMs };
      segmentsRef.current.push(segment);
      if (active.phase === "working") workingSegmentsRef.current.push(segment);
    }
    activeSegmentRef.current = null;
  };

  const clearSessionMetrics = () => {
    activeSegmentRef.current = null;
    segmentsRef.current = [];
    workingSegmentsRef.current = [];
    hasStartedRef.current = false;
    setDistance("");
    setInclineDraft("0");
    setActiveIncline(0);
    setSaved(false);
    setSaving(false);
  };

  useEffect(() => {
    if (initialRecommendedMinutesRef.current === recommendedMinutes) return;
    initialRecommendedMinutesRef.current = recommendedMinutes;
    if (running || hasStartedRef.current) return;
    setMinutes(recommendedMinutes);
    setRemaining(recommendedMinutes * 60);
    setDone(false);
    setCooldown(false);
    setWarmup(false);
    setWarmupComplete(false);
    setCountUpSeconds(0);
    endAtRef.current = null;
    countUpStartedAtRef.current = null;
    alertedRef.current = false;
    clearSessionMetrics();
  }, [recommendedMinutes, running]);

  useEffect(() => {
    if (!running) return undefined;
    const interval = setInterval(() => {
      const now = Date.now();
      if (cooldown || warmupComplete) {
        if (countUpStartedAtRef.current) {
          setCountUpSeconds(Math.max(0, Math.floor((now - countUpStartedAtRef.current) / 1000)));
        }
        return;
      }
      const next = Math.max(0, Math.ceil((endAtRef.current - now) / 1000));
      setRemaining(next);
      if (next === 0 && warmup) {
        const warmupEndedAt = endAtRef.current;
        setWarmupComplete(true);
        countUpStartedAtRef.current = warmupEndedAt;
        setCountUpSeconds(0);
      } else if (next === 0) {
        const targetReachedAt = endAtRef.current;
        closeInclineSegment(targetReachedAt);
        setWorkingDurationSeconds(Math.round(workingSegmentsRef.current.reduce((sum, segment) => sum + segment.duration_ms, 0) / 1000));
        activeSegmentRef.current = { incline: activeIncline, startedAt: targetReachedAt, phase: "cooldown" };
        countUpStartedAtRef.current = targetReachedAt;
        setCountUpSeconds(0);
        setCooldown(true);
        if (!alertedRef.current) { alertedRef.current = true; playRestBeep(); }
      }
    }, 250);
    return () => clearInterval(interval);
  }, [running, cooldown, warmup, warmupComplete, minutes, activeIncline]);

  const adjustMinutes = delta => {
    if (running || done || cooldown) return;
    const next = Math.max(5, Math.min(60, minutes + delta));
    if (next === minutes) return;
    setMinutes(next);
    if (!warmup) setRemaining(current => Math.max(0, current + delta * 60));
  };

  const startOrResume = () => {
    if (done) {
      setMinutes(recommendedMinutes);
      setRemaining((warmup ? warmupMinutes : recommendedMinutes) * 60);
      setDone(false);
      setCooldown(false);
      setCountUpSeconds(0);
      clearSessionMetrics();
      alertedRef.current = false;
      const now = Date.now();
      endAtRef.current = now + (warmup ? warmupMinutes : recommendedMinutes) * 60000;
      countUpStartedAtRef.current = null;
      activeSegmentRef.current = { incline: activeIncline, startedAt: now, phase: warmup ? "warmup" : "working" };
      hasStartedRef.current = true;
      setRunning(true);
      return;
    }
    const now = Date.now();
    if (cooldown || warmupComplete) {
      countUpStartedAtRef.current = now - countUpSeconds * 1000;
      activeSegmentRef.current = { incline: activeIncline, startedAt: now, phase: cooldown ? "cooldown" : "warmup" };
      setRunning(true);
      return;
    }
    if (!hasStartedRef.current) {
      segmentsRef.current = [];
      workingSegmentsRef.current = [];
      activeSegmentRef.current = { incline: activeIncline, startedAt: now, phase: warmup ? "warmup" : "working" };
      hasStartedRef.current = true;
    } else {
      activeSegmentRef.current = { incline: activeIncline, startedAt: now, phase: warmup ? "warmup" : "working" };
    }
    endAtRef.current = now + remaining * 1000;
    setRunning(true);
  };

  const pause = () => {
    const now = Date.now();
    if ((cooldown || warmupComplete) && countUpStartedAtRef.current) {
      setCountUpSeconds(Math.max(0, Math.floor((now - countUpStartedAtRef.current) / 1000)));
      countUpStartedAtRef.current = null;
    } else if (endAtRef.current) {
      setRemaining(Math.max(0, Math.ceil((endAtRef.current - now) / 1000)));
    }
    closeInclineSegment(now);
    setRunning(false);
  };

  const reset = () => {
    setRunning(false);
    setMinutes(recommendedMinutes);
    setRemaining(recommendedMinutes * 60);
    setDone(false);
    setCooldown(false);
    setWarmup(false);
    setWarmupComplete(false);
    setCountUpSeconds(0);
    endAtRef.current = null;
    countUpStartedAtRef.current = null;
    alertedRef.current = false;
    clearSessionMetrics();
  };

  const finishSession = () => {
    if (!hasStartedRef.current || done) return;
    const now = Date.now();
    if (running) {
      if ((cooldown || warmupComplete) && countUpStartedAtRef.current) {
        setCountUpSeconds(Math.max(0, Math.floor((now - countUpStartedAtRef.current) / 1000)));
        countUpStartedAtRef.current = null;
      } else if (!cooldown && !warmupComplete && endAtRef.current) {
        setRemaining(Math.max(0, Math.ceil((endAtRef.current - now) / 1000)));
      }
      closeInclineSegment(now);
    }
    if (!cooldown && !warmup && !warmupComplete) {
      const workingMs = workingSegmentsRef.current.reduce((sum, segment) => sum + segment.duration_ms, 0);
      const active = activeSegmentRef.current;
      if (active?.phase === "working") {
        setWorkingDurationSeconds(Math.round((workingMs + Math.max(0, now - active.startedAt)) / 1000));
      } else {
        setWorkingDurationSeconds(Math.round(workingMs / 1000));
      }
    }
    setRunning(false);
    setDone(true);
  };

  const updateIncline = () => {
    const next = Number(inclineDraft);
    if (!Number.isFinite(next) || next < 0 || next > 20) return;
    if (next === activeIncline) return;
    const now = Date.now();
    if (running) {
      closeInclineSegment(now);
      activeSegmentRef.current = { incline: next, startedAt: now, phase: cooldown ? "cooldown" : warmup || warmupComplete ? "warmup" : "working" };
    }
    setActiveIncline(next);
  };

  const startWorking = () => {
    const now = Date.now();
    if (running) closeInclineSegment(now);
    countUpStartedAtRef.current = null;
    setCountUpSeconds(0);
    setWarmupComplete(false);
    setWarmup(false);
    setRemaining(minutes * 60);
    endAtRef.current = now + minutes * 60000;
    activeSegmentRef.current = { incline: activeIncline, startedAt: now, phase: "working" };
    setRunning(true);
  };

  const startCooldown = () => {
    if (done || cooldown || !hasStartedRef.current) return;
    const now = Date.now();
    if (running && endAtRef.current) {
      const next = Math.max(0, Math.ceil((endAtRef.current - now) / 1000));
      setRemaining(next);
      closeInclineSegment(now);
      activeSegmentRef.current = { incline: activeIncline, startedAt: now };
    }
    setWorkingDurationSeconds(Math.round(workingSegmentsRef.current.reduce((sum, segment) => sum + segment.duration_ms, 0) / 1000));
    countUpStartedAtRef.current = now;
    setCountUpSeconds(0);
    setCooldown(true);
  };

  const completedSegments = segmentsRef.current;
  const totalTrackedMs = completedSegments.reduce((sum, segment) => sum + segment.duration_ms, 0);
  const averageIncline = totalTrackedMs > 0
    ? completedSegments.reduce((sum, segment) => sum + segment.incline_pct * segment.duration_ms, 0) / totalTrackedMs
    : 0;
  const durationSeconds = Math.round(totalTrackedMs / 1000);
  const activeDurationForSpeed = cooldown || done ? workingDurationSeconds : 0;
  const activeAverageSpeed = activeDurationForSpeed > 0 && Number(distance) > 0 ? Number(distance) / (activeDurationForSpeed / 3600) : null;
  const overallAverageSpeed = durationSeconds > 0 && Number(distance) > 0 ? Number(distance) / (durationSeconds / 3600) : null;
  const display = value => `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
  const progress = cooldown ? 100 : Math.max(0, Math.min(100, ((minutes * 60 - remaining) / (minutes * 60)) * 100));

  const save = async () => {
    const miles = Number(distance);
    if (!Number.isFinite(miles) || miles <= 0 || durationSeconds <= 0 || saving || saved) return;
    setSaving(true);
    try {
      const result = await onSave({
        distance_miles: miles,
        duration_seconds: durationSeconds,
        average_incline_pct: Number(averageIncline.toFixed(2)),
        incline_segments: completedSegments.map(segment => ({
          incline_pct: segment.incline_pct,
          duration_seconds: Number((segment.duration_ms / 1000).toFixed(2))
        }))
      });
      if (result) setSaved(true);
    } catch (error) {
      console.error("Cardio history save failed:", error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ background:C.card, border:`1px solid ${C.bdr}`, borderRadius:14, padding:16, marginTop:10 }}>
      <div style={{ fontSize:11, color:C.mut, fontWeight:700, letterSpacing:1, textTransform:"uppercase" }}>{warmup ? "Warm-up" : cooldown ? "Cool down" : "Working cardio"}</div>
      {!hasStartedRef.current && !done && (
        <button onClick={() => { const next = !warmup; setWarmup(next); setRemaining((next ? warmupMinutes : minutes) * 60); }} style={{ display:"block", margin:"8px auto 0", padding:"7px 11px", border:"1px solid " + (warmup ? C.teal : C.bdr), borderRadius:8, background:warmup ? C.teal+"18" : "transparent", color:warmup ? C.teal : C.mut, fontSize:11, fontWeight:700, cursor:"pointer" }}>
          {warmup ? "✓ 5-minute warm-up added · Remove" : "+ Add 5-minute warm-up"}
        </button>
      )}
      <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:12, margin:"14px 0" }}>
        <button onClick={() => adjustMinutes(-5)} disabled={running || done || minutes <= 5}
          style={{ width:42, height:42, borderRadius:9, border:`1px solid ${C.bdr}`, background:"transparent", color:C.txt, fontSize:22, cursor:"pointer", opacity:running || done || minutes <= 5?0.4:1 }}>−</button>
        <div style={{ textAlign:"center", minWidth:92 }}>
          <div style={{ fontSize:11, color:C.mut }}>Working target</div>
          <div style={{ fontSize:21, fontWeight:800, color:C.teal }}>{minutes} min</div>
        </div>
        <button onClick={() => adjustMinutes(5)} disabled={running || done || minutes >= 60}
          style={{ width:42, height:42, borderRadius:9, border:`1px solid ${C.bdr}`, background:"transparent", color:C.txt, fontSize:22, cursor:"pointer", opacity:running || done || minutes >= 60?0.4:1 }}>+</button>
      </div>
      <div style={{ textAlign:"center", fontSize:54, lineHeight:1.2, fontWeight:800, fontVariantNumeric:"tabular-nums", color:done?C.grn:cooldown?C.teal:C.txt }}>{display(cooldown || warmupComplete ? countUpSeconds : remaining)}</div>
      <div style={{ textAlign:"center", color:C.mut, fontSize:10, marginTop:2 }}>{done ? "Session finished" : cooldown ? "Cool down · elapsed time" : warmupComplete ? "Warm-up complete · elapsed time" : warmup ? "Warm-up · time remaining" : "Working interval · time remaining"}</div>
      <div style={{ height:6, borderRadius:6, background:C.bdr, overflow:"hidden", margin:"14px 4px 18px" }}>
        <div style={{ width:`${progress}%`, height:"100%", background:C.teal, transition:"width 250ms linear" }} />
      </div>
      <div style={{ display:"flex", gap:8 }}>
        <button onClick={running?pause:startOrResume} style={{ flex:2, padding:13, border:0, borderRadius:9, background:running?C.org:C.teal, color:C.bg, fontSize:13, fontWeight:800, cursor:"pointer" }}>{running?"Pause":done?"Start new session":cooldown?"Resume":warmupComplete?"Resume warm-up":hasStartedRef.current?"Resume":"Start"}</button>
        <button onClick={reset} style={{ flex:1, padding:13, border:`1px solid ${C.bdr}`, borderRadius:9, background:"transparent", color:C.txt, fontSize:13, fontWeight:700, cursor:"pointer" }}>Reset</button>
      </div>
      {(running || (hasStartedRef.current && !done)) && (
        <div style={{ display:"flex", gap:8, marginTop:8 }}>
          {warmup && <button onClick={startWorking} style={{ flex:1, padding:11, border:`1px solid ${C.teal}`, borderRadius:9, background:C.teal+"11", color:C.teal, fontSize:12, fontWeight:800, cursor:"pointer" }}>Skip Warm-Up</button>}
          {warmupComplete && <button onClick={startWorking} style={{ flex:1, padding:11, border:`1px solid ${C.teal}`, borderRadius:9, background:C.teal+"11", color:C.teal, fontSize:12, fontWeight:800, cursor:"pointer" }}>Start Working Session</button>}
          {!cooldown && !warmup && !warmupComplete && <button onClick={startCooldown} style={{ flex:1, padding:11, border:`1px solid ${C.teal}`, borderRadius:9, background:C.teal+"11", color:C.teal, fontSize:12, fontWeight:800, cursor:"pointer" }}>Cool Down</button>}
          <button onClick={finishSession} style={{ flex:1, padding:11, border:`1px solid ${C.org}`, borderRadius:9, background:"transparent", color:C.org, fontSize:12, fontWeight:800, cursor:"pointer" }}>Finish Session</button>
        </div>
      )}
      <div style={{ borderTop:`1px solid ${C.bdr}`, marginTop:18, paddingTop:14 }}>
        <div style={{ color:C.txt, fontSize:12, fontWeight:700, marginBottom:8 }}>Walking metrics</div>
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:9 }}>
          <label style={{ color:C.mut, fontSize:10 }}>
            Distance (miles)
            <input type="number" min="0" step="0.01" value={distance} onChange={e => setDistance(e.target.value)} placeholder="e.g. 1.2" style={{ display:"block", boxSizing:"border-box", width:"100%", marginTop:5, padding:10, borderRadius:8, border:`1px solid ${C.bdr}`, background:C.c2, color:C.txt, fontSize:13 }} />
          </label>
          <label style={{ color:C.mut, fontSize:10 }}>
            Current incline (%)
            <input type="number" min="0" max="20" step="0.5" value={inclineDraft} onChange={e => setInclineDraft(e.target.value)} style={{ display:"block", boxSizing:"border-box", width:"100%", marginTop:5, padding:10, borderRadius:8, border:`1px solid ${C.bdr}`, background:C.c2, color:C.txt, fontSize:13 }} />
          </label>
        </div>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:8, marginTop:9 }}>
          <div style={{ color:C.mut, fontSize:10 }}>Tracking at <strong style={{ color:C.teal }}>{activeIncline}%</strong></div>
          <button onClick={updateIncline} disabled={done || Number(inclineDraft) === activeIncline || !Number.isFinite(Number(inclineDraft)) || Number(inclineDraft) < 0 || Number(inclineDraft) > 20}
            style={{ padding:"7px 10px", border:0, borderRadius:7, background:C.teal, color:C.bg, fontSize:10, fontWeight:800, opacity:done || Number(inclineDraft) === activeIncline ? 0.45 : 1 }}>Update incline</button>
        </div>
        {done && <div style={{ color:C.txt, fontSize:11, marginTop:10 }}>Average incline: <strong>{averageIncline.toFixed(2)}%</strong> · Total duration: <strong>{display(durationSeconds)}</strong></div>}
        {done && Number(distance) > 0 && <div style={{ color:C.txt, fontSize:11, marginTop:6, display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}><div>Working average speed: <strong style={{ color:C.teal }}>{activeAverageSpeed?.toFixed(2)} mph</strong><div style={{ color:C.mut, fontSize:9 }}>Before cool down · {display(activeDurationForSpeed)}</div></div><div>Overall average speed: <strong style={{ color:C.teal }}>{overallAverageSpeed?.toFixed(2)} mph</strong><div style={{ color:C.mut, fontSize:9 }}>Including cool down · {display(durationSeconds)}</div></div></div>}
        {done && !saved && (
          <div style={{ marginTop:10 }}>
            <button onClick={save} disabled={saving || !Number.isFinite(Number(distance)) || Number(distance) <= 0 || durationSeconds <= 0 || IS_VERCEL_PREVIEW}
              style={{ width:"100%", padding:11, border:0, borderRadius:8, background:C.grn, color:C.bg, fontSize:12, fontWeight:800, opacity:saving || !distance || Number(distance) <= 0 || IS_VERCEL_PREVIEW?0.5:1 }}>
              {saving?"Saving…":"Save to Cardio History"}
            </button>
            {IS_VERCEL_PREVIEW && <div style={{ color:C.mut, fontSize:10, marginTop:5 }}>Saving is disabled in preview mode.</div>}
          </div>
        )}
        {saved && <div style={{ color:C.grn, fontSize:11, marginTop:10, fontWeight:700 }}>Saved to Cardio History.</div>}
      </div>
    </div>
  );
}

function CardioView({ recommendedMinutes }) {
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");

  const loadHistory = async () => {
    if (IS_VERCEL_PREVIEW) return;
    setHistoryLoading(true);
    try {
      const cardioResult = await supabase.from("cardio_sessions").select("id, date, duration_seconds, distance_miles, average_incline_pct, created_at").order("date", { ascending: false }).order("created_at", { ascending: false }).limit(60);
      if (cardioResult.error) throw cardioResult.error;
      setHistory(cardioResult.data || []);
      setHistoryError("");
    } catch (error) {
      console.error("Training history load failed:", error);
      setHistoryError("Unable to load training history. Please try again.");
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => { loadHistory(); }, []);

  const saveCardioSession = async metrics => {
    if (IS_VERCEL_PREVIEW) return false;
    const now = new Date();
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const { error } = await supabase.from("cardio_sessions").insert({
      date: localDate,
      duration_seconds: metrics.duration_seconds,
      distance_miles: metrics.distance_miles,
      average_incline_pct: metrics.average_incline_pct,
      incline_segments: metrics.incline_segments
    });
    if (error) {
      setHistoryError("Unable to save cardio session. Please try again.");
      return false;
    }
    await loadHistory();
    return true;
  };

  const displayDuration = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <div>
      <div style={{ fontSize:18, fontWeight:800, color:C.teal, marginTop:12 }}>Cardio</div>
      <div style={{ color:C.mut, fontSize:12, marginTop:5 }}>Three sessions per week: after each lower-body workout and one flexible day.</div>
      <CardioTimer recommendedMinutes={recommendedMinutes} onSave={saveCardioSession} />
      <div style={{ background:C.c2, borderRadius:10, padding:12, marginTop:12 }}>
        <div style={{ color:C.txt, fontSize:12, fontWeight:700, marginBottom:5 }}>Cardio History</div>
        {historyLoading && <div style={{ color:C.mut, fontSize:10 }}>Loading history…</div>}
        {!historyLoading && !historyError && history.length === 0 && <div style={{ color:C.mut, fontSize:10 }}>No cardio sessions saved yet.</div>}
        {!historyLoading && history.map(item => (
          <div key={item.id} style={{ borderTop:`1px solid ${C.bdr}`, paddingTop:8, marginTop:8 }}>
            <div style={{ color:C.txt, fontSize:11, fontWeight:700 }}>{new Date(item.date + "T00:00:00").toLocaleDateString()}</div>
            <div style={{ color:C.mut, fontSize:10, marginTop:3 }}>{Number(item.distance_miles).toFixed(2)} mi · {displayDuration(item.duration_seconds)} · {Number(item.average_incline_pct).toFixed(2)}% average incline</div>
          </div>
        ))}
      </div>
      <div style={{ background:C.c2, borderRadius:10, padding:12, marginTop:12 }}>
        <div style={{ color:C.txt, fontSize:12, fontWeight:700, marginBottom:5 }}>Meso 7 progression</div>
        <div style={{ color:C.mut, fontSize:11, lineHeight:1.7 }}>Weeks 1–2: 20 minutes · Weeks 3–4: 25 minutes · Week 5: 30 minutes · Deload: 20 minutes.</div>
        <div style={{ color:C.mut, fontSize:11, marginTop:6 }}>Keep effort moderate and use an incline your knee tolerates.</div>
      </div>
    </div>
  );
}

function AnalyticsView() {
  return <AnalyticsDashboard />;
}

export default function App() {
  const [routine, setRoutine] = useState(() => {
    try {
      const saved = localStorage.getItem('training-hub-next-routine');
      if (saved != null) return parseInt(saved) || 0;
    } catch(e) {}
    return 0;
  });
  const [week, setWeek] = useState(0);
  const [allSets, setAllSets] = useState({});
  const [showExport, setShowExport] = useState(false);
  const [copied, setCopied] = useState(false);
  const [timer, setTimer] = useState(null);
  const [timerKey, setTimerKey] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [showSessionLoading, setShowSessionLoading] = useState(false);
  const [startupSelectionReady, setStartupSelectionReady] = useState(false);
  const [currentSession, setCurrentSession] = useState(null);
  const [syncStatus, setSyncStatus] = useState("");
  const [dbConnected, setDbConnected] = useState(false);
  const [view, setView] = useState("workout"); // "workout", "cardio", "history", or "analytics"
  const sessionStartRef = useRef(null);
  const pendingSetSavesRef = useRef(new Set());
  const failedSetSavesRef = useRef(new Map());
  const finishingSessionIdRef = useRef(null);
  const skipSaveInFlightRef = useRef(false);
  const [sessionStarted, setSessionStarted] = useState(false);
  const [showFinishReview, setShowFinishReview] = useState(false);
  const [mesoIdx, setMesoIdx] = useState(() => getActiveMeso(localDate()));
  const [showAllMesos, setShowAllMesos] = useState(false);
  const activeMeso = MESOCYCLES[mesoIdx];
  const activeWeeks = activeMeso.weeks;
  // M3 deload week runs the M4 exercise selection — groove the new movements at deload load.
  // Sessions still log under Meso 3; deload mechanics (2 sets, 50%, rest ≤75s) apply as usual.
  const activeRoutines = (activeMeso.id === "rp-meso-3" && activeWeeks[week] && activeWeeks[week].deload)
    ? MESO4_ROUTINES
    : activeMeso.routines;
  const [soundOn, setSoundOn] = useState(false);
  const [completedWorkoutsRefresh, setCompletedWorkoutsRefresh] = useState(0);
  const [completedWorkoutsThisWeek, setCompletedWorkoutsThisWeek] = useState(0);

  const activeRoutineKeys = Object.keys(activeRoutines);
  const r = activeRoutines[activeRoutineKeys[routine]];
  const rKey = activeRoutineKeys[routine];
  const today = localDate();
  const sessionKey = getWorkoutSessionKey(today, activeMeso.id, rKey, week + 1);

  // Weekly completion is based only on saved, completed Supabase sessions.
  // Count distinct training days so duplicate completed records cannot inflate progress.
  useEffect(() => {
    let cancelled = false;
    db.getCompletedWorkoutDays(activeMeso.shortName, week + 1).then(count => {
      if (cancelled) return;
      setCompletedWorkoutsThisWeek(count);
    }).catch(error => {
      console.error("Weekly workout completion load failed:", error);
      if (!cancelled) setCompletedWorkoutsThisWeek(0);
    });
    return () => { cancelled = true; };
  }, [activeMeso.shortName, week, completedWorkoutsRefresh]);


  // Skip state is stored on the session so it is available to analytics and survives devices.
  const [skippedExercises, setSkippedExercises] = useState({});
  const toggleExerciseSkip = useCallback(async (key) => {
    if (!currentSession || isSessionFinishing(finishingSessionIdRef.current, currentSession.id)) {
      setSyncStatus("Skip change not saved — no editable workout session is available.");
      return false;
    }
    if (skipSaveInFlightRef.current) return false;
    skipSaveInFlightRef.current = true;
    const next = { ...skippedExercises };
    if (next[key]) delete next[key];
    else next[key] = true;
    const skippedNames = Object.keys(next)
      .filter(k => k.startsWith(sessionKey + "|") && next[k])
      .map(k => k.slice((sessionKey + "|").length));
    try {
      const updated = await db.updateSession(currentSession.id, { skipped_exercises: skippedNames });
      setSkippedExercises(next);
      try { localStorage.setItem("training-hub-skipped-exercises", JSON.stringify(next)); } catch (e) {}
      setCurrentSession(prev => prev?.id === updated.id ? { ...prev, ...updated } : prev);
      setSyncStatus("skip saved ✓");
      return true;
    } catch (error) {
      console.error("Skip save error:", error);
      setSyncStatus("Skip change not saved — retry the skip action.");
      return false;
    } finally {
      skipSaveInFlightRef.current = false;
    }
  }, [skippedExercises, currentSession, sessionKey]);


  // Resolve workout recovery before creating/loading a session. Without this gate,
  // the initial default routine/week can create an orphan session before history
  // selection finishes and changes the workout shown to the user.
  useEffect(() => {
    if (IS_VERCEL_PREVIEW) {
      setSyncStatus("Preview mode — workout database actions are disabled to protect production data.");
      setLoaded(true);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const [activeSessions, recentSessions] = await Promise.all([
          db.getInProgressSessions(activeMeso.shortName),
          db.getRecentSessions(20)
        ]);
        const selection = getStartupRecoverySelection(
          activeSessions,
          recentSessions,
          activeMeso.shortName,
          today,
          activeRoutineKeys,
          activeWeeks.length
        );
        if (cancelled) return;
        if (selection.routineIndex != null) setRoutine(selection.routineIndex);
        if (selection.weekIndex != null) setWeek(selection.weekIndex);
        setStartupSelectionReady(true);
      } catch (error) {
        console.error("Workout startup recovery failed:", error);
        if (!cancelled) {
          // Do not create a new session using an unverified default routine/week.
          setSyncStatus("Unable to verify workout history. Reload or check your connection; no new workout session was created.");
          setLoaded(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);



  // One-time: rename exercise with degree symbol so DB matches app
  useEffect(() => {
    if (IS_VERCEL_PREVIEW) return;
    supabase.from('exercises').update({ name: 'Smith Incline Press' }).eq('name', 'Smith Incline Press (30°)').then(() => {});
  }, []);

  // One-time: back-fill W5 RIR from localStorage into Supabase sets.notes
  useEffect(() => {
    if (IS_VERCEL_PREVIEW) return;
    if (localStorage.getItem('training-hub-rir-migrated-v1')) return;
    let perf = {};
    try { perf = JSON.parse(localStorage.getItem('training-hub-perf-Meso-1') || '{}'); } catch(e) {}
    const w5entries = Object.entries(perf).filter(([, v]) => v.avgRir != null && v.weekNumber === 5);
    if (w5entries.length === 0) return;
    (async () => {
      const { data: sessions } = await supabase
        .from('sessions').select('id')
        .ilike('notes', 'Meso 1-W5%');
      if (!sessions || sessions.length === 0) return;
      const sessionIds = sessions.map(s => s.id);
      for (const [exName, data] of w5entries) {
        const { data: ex } = await supabase.from('exercises').select('id').eq('name', exName).single();
        if (!ex) continue;
        const { data: sets } = await supabase
          .from('sets').select('id, notes')
          .eq('exercise_id', ex.id)
          .in('session_id', sessionIds)
          .order('set_number', { ascending: false })
          .limit(1);
        if (!sets || sets.length === 0) continue;
        const existing = sets[0].notes || '';
        if (existing.includes('rir:')) continue;
        const newNotes = existing ? `${existing}|rir:${data.avgRir}` : `rir:${data.avgRir}`;
        await supabase.from('sets').update({ notes: newNotes }).eq('id', sets[0].id);
      }
      localStorage.setItem('training-hub-rir-migrated-v1', '1');
      console.log('RIR migration complete:', w5entries.length, 'exercises updated');
    })().catch(console.error);
  }, []);

  // One-time: ensure Meso 2 exercises and mesocycle row exist in Supabase
  useEffect(() => {
    if (IS_VERCEL_PREVIEW) return;
    if (localStorage.getItem('training-hub-meso2-db-setup-v1')) return;
    (async () => {
      const newExercises = [
        { name: 'Leg Extension',         muscles: 'Quads',               muscle_group: 'Quads',      cable_ratio: 1 },
        { name: 'DB Lateral Raise',     muscles: 'Side Delts',          muscle_group: 'Side Delts', cable_ratio: 1 },
        { name: 'DB Rear Delt Fly',     muscles: 'Rear Delts',          muscle_group: 'Rear Delts', cable_ratio: 1 },
        { name: 'Barbell RDL',          muscles: 'Hamstrings · Glutes', muscle_group: 'Hamstrings', cable_ratio: 1 },
      ];
      for (const ex of newExercises) {
        const { data } = await supabase.from('exercises').select('id').eq('name', ex.name).maybeSingle();
        if (!data) await supabase.from('exercises').insert(ex);
      }
      const { data: existing } = await supabase.from('mesocycles').select('id').eq('name', 'RP Hypertrophy Meso 2').maybeSingle();
      if (!existing) {
        await supabase.from('mesocycles').insert({ name: 'RP Hypertrophy Meso 2', start_date: '2026-05-24', end_date: '2026-07-05', status: 'planned' });
      }
      localStorage.setItem('training-hub-meso2-db-setup-v1', '1');
      console.log('Meso 2 DB setup complete');
    })().catch(console.error);
  }, []);

  // Versioned reconciliation: M3/M4 complete; M5 active.
  useEffect(() => {
    if (IS_VERCEL_PREVIEW) return;
    if (localStorage.getItem('training-hub-meso-dates-fix-v3')) return;
    (async () => {
      await supabase.from('mesocycles').update({end_date:'2026-07-12',status:'completed'}).eq('name','RP Hypertrophy Meso 2');
      await supabase.from('mesocycles').update({start_date:'2026-07-13',end_date:'2026-08-23',status:'completed'}).eq('name','RP Hypertrophy Meso 3');
      const {data:m4}=await supabase.from('mesocycles').select('id').eq('name','RP Hypertrophy Meso 4').maybeSingle();
      if(m4) await supabase.from('mesocycles').update({start_date:'2026-08-24',end_date:'2026-10-11',weeks:6,status:'completed'}).eq('id',m4.id);
      else await supabase.from('mesocycles').insert({name:'RP Hypertrophy Meso 4',start_date:'2026-08-24',end_date:'2026-10-11',weeks:6,status:'completed'});
      const {data:m5}=await supabase.from('mesocycles').select('id').eq('name','RP Hypertrophy Meso 5').maybeSingle();
      if(m5) await supabase.from('mesocycles').update({start_date:'2026-10-12',end_date:'2026-11-29',weeks:6,status:'active'}).eq('id',m5.id);
      else await supabase.from('mesocycles').insert({name:'RP Hypertrophy Meso 5',start_date:'2026-10-12',end_date:'2026-11-29',weeks:6,status:'active'});
      localStorage.setItem('training-hub-meso-dates-fix-v3','1');
    })().catch(console.error);
  }, []);

  // One-time: ensure Meso 3 exercises and mesocycle row exist in Supabase
  useEffect(() => {
    if (IS_VERCEL_PREVIEW) return;
    if (localStorage.getItem('training-hub-meso3-db-setup-v1')) return;
    (async () => {
      const newExercises = [
        { name: 'Smith Hip Thrust', muscles: 'Glutes', muscle_group: 'Glutes', cable_ratio: 1 },
      ];
      for (const ex of newExercises) {
        const { data } = await supabase.from('exercises').select('id').eq('name', ex.name).maybeSingle();
        if (!data) await supabase.from('exercises').insert(ex);
      }
      const { data: existing } = await supabase.from('mesocycles').select('id').eq('name', 'RP Hypertrophy Meso 3').maybeSingle();
      if (!existing) {
        await supabase.from('mesocycles').insert({ name: 'RP Hypertrophy Meso 3', start_date: '2026-07-05', end_date: '2026-08-16', status: 'planned' });
      }
      localStorage.setItem('training-hub-meso3-db-setup-v1', '1');
      console.log('Meso 3 DB setup complete');
    })().catch(console.error);
  }, []);

  // Avoid flashing a loading message for fast workout/week/mesocycle switches.
  // The session remains unavailable for logging until the existing load completes.
  useEffect(() => {
    if (loaded) {
      setShowSessionLoading(false);
      return undefined;
    }
    const timer = setTimeout(() => setShowSessionLoading(true), 300);
    return () => clearTimeout(timer);
  }, [loaded, sessionKey]);

  // Load session only after startup recovery has selected the correct routine/week.
  useEffect(() => {
    if (IS_VERCEL_PREVIEW || !startupSelectionReady) return;
    let cancelled = false;
    // Invalidate the previous session immediately. Never let set logging target
    // the prior routine/week while the next session is being fetched.
    setLoaded(false);
    setCurrentSession(null);
    setAllSets({});
    setDbConnected(false);
    setSyncStatus("loading session...");
    const loadSession = async () => {
      try {
        // Include week number in session lookup so W1 and W2 are separate
        // Map routine to day number: Upper A=D1, Lower A=D2, Upper B=D3, Lower B=D4
        const dayMap = { "Upper A": 1, "Lower A": 2, "Upper B": 3, "Lower B": 4 };
        const dayNum = dayMap[rKey] || (activeRoutineKeys.indexOf(rKey) + 1);
        const weekTag = `${activeMeso.shortName}-W${week + 1}D${dayNum}-${rKey}`;
        const session = await db.getOrCreateSession(today, weekTag, week + 1, activeWeeks[week].rir);
        if (cancelled) return;

        if (!session) {
          setCurrentSession(null);
          setDbConnected(false);
          setSyncStatus("No active session could be loaded. Workout logging is disabled to protect your data.");
        } else {
        // Restore every persisted set before publishing the session to the workout UI.
        const sessionSets = await db.loadSession(session.id);
        if (cancelled) return;
        const rebuilt = {};
        Object.entries(sessionSets).forEach(([exName, sets]) => {
          rebuilt[`${sessionKey}|${exName}`] = sets;
        });
        const count = Object.values(sessionSets).reduce((sum, ex) => sum + Object.keys(ex).length, 0);

        const persistedSkipped = Array.isArray(session.skipped_exercises) ? session.skipped_exercises : [];
        const legacySkipped = (() => {
          try { return JSON.parse(localStorage.getItem("training-hub-skipped-exercises") || "{}"); }
          catch (e) { return {}; }
        })();
        const restoredSkipped = { ...legacySkipped };
        Object.keys(restoredSkipped).forEach(key => {
          if (key.startsWith(sessionKey + "|")) delete restoredSkipped[key];
        });
        persistedSkipped.forEach(name => { restoredSkipped[`${sessionKey}|${name}`] = true; });

        if (cancelled) return;
        setSkippedExercises(restoredSkipped);
        setAllSets(rebuilt);
        setCurrentSession(session);
        setDbConnected(true);
        setSyncStatus(count > 0 ? `restored ${count} sets` : "ready");
        }
      } catch (e) {
        console.error('Load error:', e);
        // Surface the actual Supabase/session-loading failure for diagnosis.
        // Keep this read-only: do not alter local or remote workout data.
        const detail = e?.code ? `${e.code}: ${e?.message || String(e)}` : (e?.message || String(e));
        if (!cancelled) setSyncStatus(`offline — ${detail.slice(0, 140)}`);
      }
      if (!cancelled) setLoaded(true);
    };
    loadSession();
    return () => { cancelled = true; };
  }, [startupSelectionReady, today, rKey, week, sessionKey]);

  // Sync a set to Supabase
  const syncToDb = useCallback((exercise, setNum, reps, weight, band, rir, muscles) => {
    if (!currentSession || currentSession.status === "completed") {
      setSyncStatus("NOT SAVED — start a new session before changing a completed workout.");
      return Promise.resolve(null);
    }
    if (isSessionFinishing(finishingSessionIdRef.current, currentSession.id)) {
      setSyncStatus("NOT SAVED — session is being finalized.");
      return Promise.resolve(null);
    }
    setSyncStatus("saving...");
    const saveKey = getSetSaveKey(currentSession.id, exercise, setNum);
    const savePromise = db.logSet(currentSession.id, exercise, setNum, reps, weight, band, rir, muscles)
      .then(result => {
        if (!result) throw new Error("Supabase did not confirm the set save.");
        failedSetSavesRef.current.delete(saveKey);
        setSyncStatus("saved ✓");
        setTimeout(() => setSyncStatus(""), 2000);
        return result;
      })
      .catch(error => {
        console.error("Sync error:", error);
        failedSetSavesRef.current.set(saveKey, error);
        setSyncStatus("Set save failed — retry before finishing");
        return null;
      });
    pendingSetSavesRef.current.add(savePromise);
    savePromise.finally(() => pendingSetSavesRef.current.delete(savePromise)).catch(() => {});
    return savePromise;
  }, [currentSession]);

  // Track deletes in the same integrity ledger as set writes. Completion must wait
  // for a delete and must not mark the workout complete if the delete failed.
  const deleteFromDb = useCallback((exercise, setNum) => {
    if (!currentSession) return Promise.resolve(null);
    if (isSessionFinishing(finishingSessionIdRef.current, currentSession.id)) return Promise.resolve(null);
    const saveKey = getSetSaveKey(currentSession.id, exercise, setNum);
    const deletePromise = db.deleteSet(currentSession.id, exercise, setNum)
      .then(result => {
        failedSetSavesRef.current.delete(saveKey);
        return result;
      })
      .catch(error => {
        failedSetSavesRef.current.set(saveKey, error);
        setSyncStatus("Set deletion failed — retry before finishing");
        console.error("Delete error:", error);
        return null;
      });
    pendingSetSavesRef.current.add(deletePromise);
    deletePromise.finally(() => pendingSetSavesRef.current.delete(deletePromise)).catch(() => {});
    return deletePromise;
  }, [currentSession]);

  const saveToStorage = useCallback(() => {}, []);

  // Count progress
  const totalExercises = r.sections.reduce((s, sec) => s + sec.exercises.length, 0);
  const doneExercises = r.sections.reduce((s, sec) => {
    return s + sec.exercises.filter(ex => {
      const key = `${sessionKey}|${ex.name}`;
      return !!skippedExercises[key] ||
        Object.keys(allSets[key] || {}).length >= getProgrammedSetCount(ex, activeWeeks[week], week);
    }).length;
  }, 0);

  // Export data for Claude
  const exportData = () => {
    const lines = [`SESSION: ${rKey} | ${today} | Week ${week + 1} | ${activeWeeks[week].rir}`];
    r.sections.forEach(sec => {
      sec.exercises.forEach(ex => {
        const key = `${sessionKey}|${ex.name}`;
        const sets = allSets[key] || {};
        const setEntries = Object.entries(sets).sort((a, b) => a[0] - b[0]);
        if (setEntries.length > 0) {
          lines.push(`${ex.name}: ${setEntries.map(([n, d]) => `${d.reps}×${d.wt}`).join(", ")}`);
        }
      });
    });
    return lines.join("\n");
  };

  const totalSetsLogged = Object.values(allSets).reduce((s, ex) => s + Object.keys(ex).length, 0);

  const startRest = useCallback((seconds, exName, setNum, totalSets) => {
    // Issue #2: Cap rest at 75s during deload weeks
    const isDeload = activeWeeks[week]?.deload;
    const deloadRest = isDeload ? Math.min(seconds, 75) : seconds;
    setTimerKey(k => k + 1);
    setTimer({ seconds: deloadRest, exName, setNum, totalSets });
  }, [activeWeeks, week]);

  // Build next set info for the RestTimer's NextSetCard
  // Handles: next set of same exercise, OR first set of next exercise
  // Returns null only for the very last set of the very last exercise
  const getNextSetInfo = useCallback(() => {
    if (!timer) return null;
    const wkData = activeWeeks[week];
    // Flatten all exercises in order
    const allExercises = r.sections.flatMap(sec => sec.exercises);
    const currentIdx = allExercises.findIndex(ex => ex.name === timer.exName);
    if (currentIdx === -1) return null;
    const currentEx = allExercises[currentIdx];
    const exKey = `${sessionKey}|${currentEx.name}`;
    const logged = allSets[exKey] || {};
    const nextSetNum = timer.setNum + 1;

    const currentTotalSets = getProgrammedSetCount(currentEx, wkData, week);

    const getSmartRecommendation = (ex, minStep, baseTarget) => {
      const perfKey = 'training-hub-perf-' + activeMeso.shortName.replace(/\s+/g, '-');
      let perf = {};
      try { perf = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
      return getExerciseLoadRecommendation(ex, perf[ex.name], week + 1, wkData, activeMeso.shortName, minStep, baseTarget);
    };

    // Deload weight helper: actual last-week avgWt × 0.5 from localStorage, fallback to programmed × 0.5
    const getDeloadWt = (ex) => {
      const step = getExerciseLoadStep(ex);
      if (wkData.preDeloaded) return ex.wt || null; // ex.wt already deloaded by makeDeloadRoutines
      const perfKey = 'training-hub-perf-' + activeMeso.shortName.replace(/\s+/g, '-');
      let perf = {};
      try { perf = JSON.parse(localStorage.getItem(perfKey) || '{}'); } catch(e) {}
      const last = perf[ex.name];
      const baseWt = (last && last.avgWt != null) ? last.avgWt : ex.wt;
      const dlRound = ex.name.startsWith("DB ") ? Math.floor : Math.round;
      // Deload uses about 50% of recent working load, rounded to the normal increment.
      return baseWt ? dlRound(baseWt * 0.5 / step) * step : null;
    };

    if (nextSetNum <= currentTotalSets) {
      // Next set of SAME exercise
      const exCat = getExCategory(currentEx.name, currentEx.rest);
      const minStep = getExerciseLoadStep(currentEx);
      const weeklyAdd = wkData[exCat] || 0;
      const baseTarget = wkData.deload ? getDeloadWt(currentEx) : (currentEx.wt != null ? (activeMeso.shortName === "Meso 7" ? Math.round(currentEx.wt / minStep) * minStep : Math.round((currentEx.wt + weeklyAdd) / minStep) * minStep) : null);
      const recommendation = getSmartRecommendation(currentEx, minStep, baseTarget);
      const lastLogged = logged[timer.setNum];
      const targetWt = lastLogged ? lastLogged.wt : recommendation.weight;
      const targetReps = lastLogged ? String(lastLogged.reps) : String(recommendation.targetReps != null ? recommendation.targetReps : (activeMeso.shortName === "Meso 5" ? getMeso5TargetReps(currentEx) : ((activeMeso.shortName === "Meso 6" || activeMeso.shortName === "Meso 7") && currentEx.targetReps != null ? currentEx.targetReps : currentEx.reps.split("-").at(-1))));
      return { exName: currentEx.name, muscles: currentEx.muscles, nextSetNum, totalSets: currentTotalSets, targetReps, targetWt, isBW: !currentEx.wt && currentEx.wt !== 0, restSeconds: currentEx.rest, isLastExInSession: false };
    }

    // Current exercise is done — find next exercise
    const nextEx = allExercises[currentIdx + 1];
    if (!nextEx) return null; // Last exercise in session — no next set card

    // First set of next exercise
    const exCat = getExCategory(nextEx.name, nextEx.rest);
    const minStep = getExerciseLoadStep(nextEx);
    const weeklyAdd = wkData[exCat] || 0;
    const baseTarget = wkData.deload ? getDeloadWt(nextEx) : (nextEx.wt != null ? (activeMeso.shortName === "Meso 7" ? Math.round(nextEx.wt / minStep) * minStep : Math.round((nextEx.wt + weeklyAdd) / minStep) * minStep) : null);
    const recommendation = getSmartRecommendation(nextEx, minStep, baseTarget);
    const targetWt = recommendation.weight;
    const targetReps = String(recommendation.targetReps != null ? recommendation.targetReps : (activeMeso.shortName === "Meso 5" ? getMeso5TargetReps(nextEx) : ((activeMeso.shortName === "Meso 6" || activeMeso.shortName === "Meso 7") && nextEx.targetReps != null ? nextEx.targetReps : nextEx.reps.split("-").at(-1))));
    const nextTotalSets = getProgrammedSetCount(nextEx, wkData, week);
    const isLastEx = currentIdx + 1 === allExercises.length - 1;
    return { exName: nextEx.name, muscles: nextEx.muscles, nextSetNum: 1, totalSets: nextTotalSets, targetReps, targetWt, isBW: !nextEx.wt && nextEx.wt !== 0, restSeconds: nextEx.rest, isLastExInSession: isLastEx, isNewExercise: true };
  }, [timer, r, sessionKey, allSets, activeWeeks, activeMeso, week]);

  // Handle logging a set from the timer's NextSetCard
  const logFromTimer = useCallback(async (exName, setNum, data, nextSetInfo) => {
    const allExercisesForSync = r.sections.flatMap(sec => sec.exercises);
    const curExForSync = allExercisesForSync.find(ex => ex.name === exName);
    const saved = await syncToDb(exName, setNum, data.reps, data.wt, data.band, data.rir ?? null, curExForSync ? curExForSync.muscles : null);
    if (!saved) return false;
    const exKey = `${sessionKey}|${exName}`;
    setAllSets(prev => ({ ...prev, [exKey]: { ...(prev[exKey] || {}), [setNum]: data } }));

    // Start rest timer for next set — unless this is the final set of the session
    if (nextSetInfo) {
      const allExercises = r.sections.flatMap(sec => sec.exercises);
      const isLastExercise = allExercises[allExercises.length - 1]?.name === exName;
      const currentEx = allExercises.find(ex => ex.name === exName);
      const isDeload = activeWeeks[week]?.deload;
      const currentTotalSets = currentEx
        ? getProgrammedSetCount(currentEx, activeWeeks[week], week)
        : nextSetInfo.totalSets;
      const isLastSet = currentEx && setNum >= currentTotalSets;
      const isFinalSetOfSession = isLastExercise && isLastSet;

      if (!isFinalSetOfSession) {
        const restEx = allExercises.find(ex => ex.name === exName);
        const restSeconds = restEx ? restEx.rest : 90;
        const cappedRest = isDeload ? Math.min(restSeconds, 75) : restSeconds;
        setTimerKey(k => k + 1);
        setTimer({ seconds: cappedRest, exName, setNum, totalSets: currentTotalSets });
      } else {
        // Final set of session — dismiss the timer overlay
        setTimer(null);
      }
    } else {
      setTimer(null);
    }
    return true;
  }, [sessionKey, syncToDb, r, activeWeeks, week]);

  // Next-set recommendations are supplementary; they must never prevent the
  // primary rest countdown from rendering if recommendation data is incomplete.
  const safeNextSetInfo = (() => {
    if (!timer) return null;
    try {
      return getNextSetInfo();
    } catch (error) {
      console.error("Next-set recommendation failed; keeping rest timer active:", error);
      return null;
    }
  })();

  const W = { background: C.bg, minHeight: "100vh", color: C.txt, fontFamily: "'SF Pro Display',system-ui,sans-serif", padding: "12px 10px", paddingTop: timer ? 64 : 12, maxWidth: 480, margin: "0 auto", overflowX: "hidden" };

  return (
    <div style={W}>
      {/* GLOBAL REST TIMER */}
      {timer && (
        <RestTimer
          key={timerKey}
          seconds={timer.seconds}
          exName={timer.exName}
          setNum={timer.setNum}
          totalSets={timer.totalSets}
          onDone={() => setTimer(null)}
          nextSetInfo={safeNextSetInfo}
          onLogFromTimer={logFromTimer}
        />
      )}

      {/* Header */}
      <div style={{ marginBottom: 8 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: C.blu, letterSpacing: -0.5 }}>TRAINING HUB</div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button onClick={() => {
                if (soundOn) { disableSound(); setSoundOn(false); }
                else { enableSound(); setSoundOn(true); }
              }}
              style={{ padding: "3px 8px", borderRadius: 6, border: `1px solid ${soundOn ? C.grn + "44" : C.org + "44"}`,
                background: soundOn ? C.grn + "15" : C.org + "15",
                color: soundOn ? C.grn : C.org, fontSize: 9, fontWeight: 600, cursor: "pointer" }}>
              {soundOn ? "🔊 On" : "🔇 Sound"}
            </button>
            {syncStatus && (
              <div style={{ fontSize: 8, color: syncStatus.includes("✓") || syncStatus === "ready" ? C.grn : syncStatus.includes("err") || syncStatus.includes("offline") ? C.red : C.mut }}>
                {syncStatus}
              </div>
            )}
            {totalSetsLogged > 0 && (
              <div style={{ fontSize: 9, color: C.grn, background: C.grn + "15", padding: "3px 8px", borderRadius: 10, fontWeight: 600 }}>
                {totalSetsLogged} sets
              </div>
            )}
            <div style={{ width: 8, height: 8, borderRadius: "50%", background: dbConnected ? C.grn : C.red }} title={dbConnected ? "Connected to database" : "Offline"} />
          </div>
        </div>
        <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
          {(
          <button onClick={() => setView("workout")}
            style={{ flex: 1, padding: "6px", borderRadius: 8, border: `1px solid ${view === "workout" ? C.blu : C.bdr}`, background: view === "workout" ? C.blu + "22" : "transparent", color: view === "workout" ? C.blu : C.mut, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
            Workout
          </button>
          )}
          <button onClick={() => setView("cardio")}
            style={{ flex: 1, padding: "6px", borderRadius: 8, border: `1px solid ${view === "cardio" ? C.teal : C.bdr}`, background: view === "cardio" ? C.teal + "22" : "transparent", color: view === "cardio" ? C.teal : C.mut, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
            Cardio
          </button>
          {(
          <button onClick={() => setView("history")}
            style={{ flex: 1, padding: "6px", borderRadius: 8, border: `1px solid ${view === "history" ? C.gld : C.bdr}`, background: view === "history" ? C.gld + "22" : "transparent", color: view === "history" ? C.gld : C.mut, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
            History
          </button>
          )}
          {<button onClick={() => setView("analytics")} style={{ flex: 1, padding: "6px", borderRadius: 8, border: "1px solid " + C.bdr, color: C.mut, fontSize: 11, fontWeight: 700, cursor: "pointer", background: "transparent" }}>Analytics</button>}
        </div>
      </div>

      {/* Mesocycle selector */}
      {MESOCYCLES.length > 1 && view === "workout" && (
        <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
          {(() => {
            const curIdx = getActiveMeso(localDate());
            const cutoff = Math.min(curIdx, mesoIdx) - 1;
            const hasHidden = MESOCYCLES.some((m, i) => !m.hideInWorkout && i < cutoff);
            if (!hasHidden) return null;
            return (
              <button onClick={() => setShowAllMesos(v => !v)}
                style={{ padding: "5px 8px", borderRadius: 6, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 10, fontWeight: 700, cursor: "pointer" }}>
                {showAllMesos ? "›" : "‹"}
              </button>
            );
          })()}
          {MESOCYCLES.map((m, i) => {
            if (m.hideInWorkout) return null;
            const curIdx = getActiveMeso(localDate());
            if (!showAllMesos && i < Math.min(curIdx, mesoIdx) - 1) return null;
            const isActive = i === mesoIdx;
            const isCurrent = i === curIdx;
            return (
              <button key={m.id} onClick={() => { setMesoIdx(i); setWeek(0); setRoutine(0); }}
                style={{ flex: 1, padding: "5px 4px", borderRadius: 6, border: `1px solid ${isActive ? C.gld : C.bdr}`,
                  background: isActive ? C.gld + "22" : "transparent",
                  color: isActive ? C.gld : C.mut, fontSize: 10, fontWeight: 600, cursor: "pointer" }}>
                {m.shortName}{isCurrent ? " ●" : ""}
              </button>
            );
          })}
        </div>
      )}

      {/* HISTORY VIEW */}
      <div style={{ display: view === "cardio" ? "block" : "none" }}>
        <CardioView recommendedMinutes={activeMeso.shortName === "Meso 7" ? (week < 2 ? 20 : week < 4 ? 25 : week === 4 ? 30 : 20) : 20} />
      </div>
      <div style={{ display: view === "history" ? "block" : "none" }}>
        <HistoryView active={view === "history"} />
      </div><div style={{ display: view === "analytics" ? "block" : "none" }}><AnalyticsView /></div>

      {/* WORKOUT VIEW — use display:none instead of unmounting to preserve typed data */}
      <div style={{ display: view === "workout" ? "block" : "none" }}>
      {!loaded && showSessionLoading && (
        <div style={{ textAlign: "center", padding: 40, color: C.mut, fontSize: 12 }}>Loading session data...</div>
      )}

      {IS_VERCEL_PREVIEW && loaded && !currentSession && (
        <div style={{ background: C.card, border: "1px solid " + C.bdr, borderRadius: 10, padding: 12, marginBottom: 10 }}>
          <div style={{ fontSize: 11, color: C.teal, fontWeight: 800, marginBottom: 5 }}>READ-ONLY PREVIEW</div>
          <div style={{ fontSize: 10, color: C.mut, marginBottom: 10 }}>Program and progression display only. Logging and database changes are disabled in preview to protect production data.</div>
          <WarmupTimer />
          <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
            {activeRoutineKeys.map((key, index) => <button key={key} onClick={() => setRoutine(index)} style={{ flex: 1, padding: "7px 2px", borderRadius: 7, border: "1px solid " + (routine === index ? C.blu : C.bdr), background: routine === index ? C.blu + "22" : "transparent", color: routine === index ? C.blu : C.mut, fontSize: 10, fontWeight: 700 }}>{key}</button>)}
          </div>
          <div style={{ display: "flex", gap: 3, marginBottom: 10 }}>
            {activeWeeks.map((w, index) => <button key={index} onClick={() => setWeek(index)} style={{ flex: 1, padding: "5px 2px", borderRadius: 6, border: "1px solid " + (week === index ? C.pur : C.bdr), background: week === index ? C.pur + "22" : "transparent", color: week === index ? C.pur : C.mut, fontSize: 9, fontWeight: 700 }}>{w.deload ? "DL" : `W${index + 1}`}</button>)}
          </div>
          <div style={{ fontSize: 11, color: C.pur, fontWeight: 800, marginBottom: 8 }}>{activeWeeks[week].rir} · {activeWeeks[week].note}</div>
          {r.sections.map((sec, si) => (
            <div key={si} style={{ marginTop: si ? 12 : 0 }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: C.mut, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 5 }}>{sec.name}</div>
              {sec.exercises.map(ex => {
                const step = getExerciseLoadStep(ex);
                const add = Number(activeWeeks[week]?.[getExCategory(ex.name, ex.rest)]) || 0;
                const load = ex.wt == null ? "Bodyweight" : activeWeeks[week]?.deload
                  ? `~${Math.round(ex.wt * 0.5 / step) * step} lb`
                  : `${activeMeso.shortName === "Meso 7" ? ex.wt : Math.round((ex.wt + add) / step) * step} lb`;
                const sets = getProgrammedSetCount(ex, activeWeeks[week], week);
                return (
                  <div key={ex.name} style={{ padding: "8px 0", borderTop: "1px solid " + C.bdr }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: C.txt }}>{ex.name}</div>
                    <div style={{ fontSize: 10, color: C.mut, marginTop: 3 }}>{sets} sets · {ex.reps} reps · target {ex.targetReps ?? ex.reps} · {load}</div>
                    {ex.note && <div style={{ fontSize: 10, color: C.org, marginTop: 3 }}>{ex.note}</div>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {!IS_VERCEL_PREVIEW && loaded && !currentSession && (
        <div role="alert" style={{ textAlign: "center", padding: 20, color: C.red, fontSize: 12, background: C.card, borderRadius: 10, marginBottom: 10 }}>
          <div style={{ fontWeight: 800, marginBottom: 6 }}>Workout unavailable — session not loaded</div>
          <div>{syncStatus || "The workout session could not be loaded from the database."}</div>
          <div style={{ marginTop: 6 }}>No sets can be logged until the database session is available. Reload the app to retry.</div>
        </div>
      )}
      {loaded && currentSession && (<>
        <WarmupTimer />

        {/* Routine tabs */}
        <div style={{ display: "flex", gap: 4, marginBottom: 6, position: "sticky", top: 0, background: C.bg, zIndex: 10, paddingBottom: 4 }}>
          {activeRoutineKeys.map((k, i) => (
            <button key={k} onClick={() => setRoutine(i)}
              style={{ flex: 1, padding: "7px 2px", borderRadius: 8, border: `1px solid ${i === routine ? C.blu : C.bdr}`, background: i === routine ? C.blu + "22" : C.card, color: i === routine ? C.blu : C.mut, fontSize: 11, fontWeight: 700, cursor: "pointer", textAlign: "center" }}>
              {k}<br /><span style={{ fontSize: 8 }}>{activeRoutines[k].day}</span>
            </button>
          ))}
        </div>

        {/* Week selector */}
        <div style={{ display: "flex", gap: 3, marginBottom: 8 }}>
          {activeWeeks.map((w, i) => (
            <button key={i} onClick={() => setWeek(i)}
              style={{ flex: 1, padding: "4px 2px", borderRadius: 6, border: `1px solid ${i === week ? C.pur : C.bdr}`, background: i === week ? C.pur + "22" : "transparent", color: i === week ? C.pur : C.mut, fontSize: 10, fontWeight: 600, cursor: "pointer" }}>
              {w.deload ? (activeMeso.id === "sculpted-strength" ? "W9 DL" : "DL") : `W${i + 1}`}
            </button>
          ))}
        </div>

        {/* Week info */}
        <div style={{ background: C.c2, borderRadius: 8, padding: "7px 10px", marginBottom: 10, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <span style={{ fontSize: 14, fontWeight: 800, color: activeWeeks[week].deload ? C.org : C.pur }}>{activeWeeks[week].rir}</span>
            <span style={{ fontSize: 10, color: C.mut, marginLeft: 8 }}>{activeWeeks[week].note}</span>
          </div>
          <div style={{ textAlign: "right", flexShrink: 0 }}>
            <div style={{ fontSize: 10, color: doneExercises === totalExercises ? C.grn : C.mut, fontWeight: 600 }}>
              {doneExercises}/{totalExercises}
            </div>
            <div style={{ fontSize: 9, color: completedWorkoutsThisWeek >= 4 ? C.grn : C.mut, fontWeight: 700, marginTop: 3, whiteSpace: "nowrap" }}>
              {Math.min(completedWorkoutsThisWeek, 4)} of 4 workouts
            </div>
          </div>
        </div>

        {/* Progress bar */}
        <div style={{ height: 3, background: C.c2, borderRadius: 2, marginBottom: 10, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${(doneExercises / totalExercises) * 100}%`, background: `linear-gradient(90deg, ${C.blu}, ${C.grn})`, transition: "width 0.3s" }} />
        </div>


        {/* Exercise cards by section */}
        {r.sections.map((sec, si) => (
          <div key={si}>
            <div style={{ fontSize: 11, fontWeight: 700, color: C.mut, textTransform: "uppercase", letterSpacing: 1, marginBottom: 4, marginTop: si > 0 ? 12 : 0 }}>{sec.name}</div>
            {sec.exercises.map((ex, ei) => {
              const isLastSec = si === r.sections.length - 1;
              const isLastEx = isLastSec && ei === sec.exercises.length - 1;
              return <ExerciseCard key={`${sessionKey}-${ex.name}`} ex={ex} week={week} weeksConfig={activeWeeks} sessionKey={sessionKey} loggedSets={allSets[`${sessionKey}|${ex.name}`]} setAllSets={setAllSets} onStartRest={startRest} onSave={saveToStorage} onSync={syncToDb} onDeleteFromDb={deleteFromDb} mesoPrefix={activeMeso.shortName} isLastExercise={isLastEx} skipped={!!skippedExercises[`${sessionKey}|${ex.name}`]} onToggleSkip={toggleExerciseSkip} />;
            })}
          </div>
        ))}

        {/* Finish Session + Export */}
        {!sessionStarted ? (
          <div style={{ marginTop: 16 }}>
            <button onClick={async () => {
              try {
                if (currentSession?.status === "completed") {
                  setSyncStatus("starting new session...");
                  const dayMap = { "Upper A": 1, "Lower A": 2, "Upper B": 3, "Lower B": 4 };
                  const dayNum = dayMap[rKey] || (activeRoutineKeys.indexOf(rKey) + 1);
                  const fresh = await db.createWorkoutSession(today, `${activeMeso.shortName}-W${week + 1}D${dayNum}-${rKey}`, week + 1, activeWeeks[week].rir);
                  setCurrentSession(fresh);
                  setAllSets(prev => {
                    const next = { ...prev };
                    Object.keys(next).forEach(key => { if (key.startsWith(sessionKey + "|")) delete next[key]; });
                    return next;
                  });
                  setSkippedExercises(prev => {
                    const next = { ...prev };
                    Object.keys(next).forEach(key => { if (key.startsWith(sessionKey + "|")) delete next[key]; });
                    return next;
                  });
                  setSyncStatus("ready");
                }
                sessionStartRef.current = Date.now();
                setSessionStarted(true);
              } catch (error) {
                console.error("Could not start a fresh workout session:", error);
                setSyncStatus("Could not start session — " + (error?.message || "try again"));
              }
            }}
              style={{ width: "100%", padding: "14px", borderRadius: 10, border: `1px solid ${C.blu}44`, background: C.blu + "11", color: C.blu, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
              ▶ Start Session
            </button>
          </div>
        ) : !showFinishReview ? (
          <div style={{ marginTop: 16, display: "flex", gap: 6 }}>
            <button onClick={() => setShowFinishReview(true)}
              style={{ flex: 1, padding: "14px", borderRadius: 10, border: `1px solid ${C.grn}44`, background: C.grn + "11", color: C.grn, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
              ✓ Finish Session
            </button>
            <button onClick={() => setShowExport(!showExport)}
              style={{ flex: 1, padding: "14px", borderRadius: 10, border: `1px solid ${C.blu}44`, background: C.blu + "11", color: C.blu, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
              {showExport ? "Hide" : "📋 Export"}
            </button>
          </div>
        ) : (
          <div style={{ marginTop: 16, background: C.card, borderRadius: 12, border: `1px solid ${C.grn}33`, padding: 14 }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: C.grn, marginBottom: 10 }}>Session Review</div>
            <div style={{ fontSize: 11, color: C.mut, marginBottom: 8 }}>
              {rKey} · {activeWeeks[week].rir} · {Math.round((Date.now() - (sessionStartRef.current || Date.now())) / 60000)} min
            </div>

            {/* Review each exercise */}
            {r.sections.map((sec, si) => (
              <div key={si}>
                {sec.exercises.map((ex, ei) => {
                  const exKey = `${sessionKey}|${ex.name}`;
                  const logged = allSets[exKey] || {};
                  const setCount = Object.keys(logged).length;
                  const isSkipped = !!skippedExercises[exKey];
                  if (setCount === 0 && !isSkipped) return null;
                  return (
                    <div key={ei} style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: isSkipped ? C.org : C.txt }}>{ex.name}{isSkipped ? " — skipped" : ""}</div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 3 }}>
                        {Object.entries(logged).sort(([a],[b]) => a - b).map(([setNum, data]) => (
                          <div key={setNum} style={{ background: C.c2, borderRadius: 6, padding: "4px 8px", fontSize: 12, fontFamily: "monospace" }}>
                            <span style={{ color: C.mut, fontSize: 9 }}>S{setNum} </span>
                            <span style={{ color: C.blu }}>{data.reps}</span>
                            <span style={{ color: C.mut }}>×</span>
                            <span style={{ color: C.gld }}>{data.wt === 0 ? "BW" : data.wt}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}

            {/* Summary */}
            {(() => {
              let totalSetsR = 0, totalVol = 0;
              Object.values(allSets).forEach(ex => {
                Object.values(ex).forEach(s => { totalSetsR++; totalVol += (s.reps || 0) * (s.wt || 0); });
              });
              return (
                <div style={{ marginTop: 8, padding: "6px 8px", background: C.c2, borderRadius: 6, fontSize: 10, color: C.mut, display: "flex", justifyContent: "space-between" }}>
                  <span>Total: <span style={{ color: C.grn, fontWeight: 600 }}>{totalSetsR} sets</span></span>
                  {totalVol > 0 && <span>Volume: <span style={{ color: C.gld, fontWeight: 600 }}>{totalVol.toLocaleString()} lb</span></span>}
                </div>
              );
            })()}

            <div style={{ fontSize: 10, color: C.org, marginTop: 10, marginBottom: 10 }}>
              Tap any exercise above to go back and edit. When ready, confirm below.
            </div>

            <div style={{ display: "flex", gap: 6 }}>
              <button onClick={() => setShowFinishReview(false)}
                style={{ flex: 1, padding: "12px", borderRadius: 8, border: `1px solid ${C.bdr}`, background: "transparent", color: C.mut, fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                ← Back to Edit
              </button>
              <button onClick={async () => {
                  if (skipSaveInFlightRef.current) {
                    setSyncStatus("Wait for the exercise skip change to finish saving before completing the workout.");
                    return;
                  }
                  if (!currentSession) {
                    setSyncStatus("Cannot finish: no active database session is loaded. Your workout has not been saved.");
                    return;
                  }
                  if (isSessionFinishing(finishingSessionIdRef.current, currentSession.id)) {
                    setSyncStatus("Session save is already in progress.");
                    return;
                  }
                  // Freeze this session before taking the pending-save snapshot. The rest timer
                  // can otherwise submit another set while completion is awaiting existing saves.
                  finishingSessionIdRef.current = currentSession.id;
                  setTimer(null);
                  const mins = Math.round((Date.now() - (sessionStartRef.current || Date.now())) / 60000);
                  const skippedNames = Object.keys(skippedExercises)
                    .filter(key => key.startsWith(sessionKey + "|") && skippedExercises[key])
                    .map(key => key.slice((sessionKey + "|").length));
                  const actualDate = localDate();
                  const completion = await finishSessionAfterSetSaves({
                    pendingSaves: pendingSetSavesRef.current,
                    failedSaveKeys: failedSetSavesRef.current.keys(),
                    sessionId: currentSession.id,
                    updateFeedback: () => db.updateSession(currentSession.id, {
                      skipped_exercises: skippedNames
                    }),
                    finishSession: () => db.finishSession(currentSession.id, mins, actualDate)
                  });
                  if (completion.status === "set_save_failed") {
                    finishingSessionIdRef.current = null;
                    setSyncStatus("A set failed to save. Check connection and retry before finishing.");
                    return;
                  }
                  if (completion.status === "feedback_save_failed") {
                    finishingSessionIdRef.current = null;
                    setSyncStatus("Could not save skipped exercises — check connection and try again");
                    return;
                  }
                  if (completion.status === "finish_failed") {
                    finishingSessionIdRef.current = null;
                    setSyncStatus("Could not finish session — check connection and try again");
                    return;
                  }
                  // Save performance data to localStorage for next-session weight/rep suggestions
                  saveSessionPerformance(allSets, sessionKey, week + 1, activeWeeks[week].rir, activeMeso.shortName, skippedExercises);
                  setCompletedWorkoutsRefresh(value => value + 1);
                  // Advance to next routine in cycle
                  const nextRoutine = (routine + 1) % activeRoutineKeys.length;
                  // If wrapping back to D1, advance to next week
                  if (nextRoutine === 0 && week < activeWeeks.length - 1) {
                    setWeek(week + 1);
                  }
                  try { localStorage.setItem('training-hub-next-routine', nextRoutine.toString()); } catch(e) {}
                  setRoutine(nextRoutine);
                  setAllSets({});
                  setCurrentSession(null);
                  setSyncStatus("session saved ✓ — next up: " + activeRoutineKeys[nextRoutine]);
                  setShowFinishReview(false);
                  setTimeout(() => setSyncStatus(""), 5000);
                }}
                style={{ flex: 1, padding: "12px", borderRadius: 8, border: "none", background: C.grn, color: C.bg, fontSize: 12, fontWeight: 800, cursor: "pointer" }}>
                ✓ Confirm & Save
              </button>
            </div>
          </div>
        )}
        {showExport && !showFinishReview && (
          <div style={{ marginTop: 8 }}>
            <pre style={{ background: C.c2, padding: 10, borderRadius: 8, fontSize: 10, color: C.txt, overflow: "auto", whiteSpace: "pre-wrap" }}>
              {exportData()}
            </pre>
            <button onClick={() => { navigator.clipboard?.writeText(exportData()); setCopied(true); setTimeout(() => setCopied(false), 3000); }}
              style={{ marginTop: 6, width: "100%", padding: "12px", borderRadius: 8, border: "none", background: copied ? C.grn : C.blu, color: C.bg, fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
              {copied ? "Copied ✓" : "Copy to Clipboard"}
            </button>
          </div>
        )}
        <div style={{ fontSize: 9, color: C.mut, textAlign: "center", marginTop: 16 }}>
          RP Hypertrophy · ForceUSA G3 · {activeMeso.name} · {today} · {dbConnected ? "☁ synced" : "offline"}
        </div>
      </>)}
      </div>
    </div>
  );
}
