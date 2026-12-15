import { createClient } from "@supabase/supabase-js";

// Deliberately separate from the workout app's existing Supabase client.
// A distinct storage key prevents AI-review sign-in/sign-out from changing
// the session state used by ordinary workout logging.
const AI_REVIEW_STORAGE_KEY = "blake-training-ai-review-auth-v1";

let aiReviewAuthClient = null;

export function getAiReviewAuthClient() {
  if (aiReviewAuthClient) return aiReviewAuthClient;

  const supabaseUrl = process.env.REACT_APP_SUPABASE_URL;
  const supabaseAnonKey = process.env.REACT_APP_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error("Supabase configuration is unavailable for AI review sign-in.");
  }

  aiReviewAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      storageKey: AI_REVIEW_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      // Email-code verification avoids URL callback handling by the
      // workout app's separate Supabase client.
      detectSessionInUrl: false,
    },
  });

  return aiReviewAuthClient;
}

export async function requestAiReviewEmailCode(email) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(normalizedEmail)) {
    throw new Error("Enter a valid email address.");
  }

  const client = getAiReviewAuthClient();
  const { error } = await client.auth.signInWithOtp({
    email: normalizedEmail,
    options: {
      // Existing, provisioned users only. Do not permit public account creation.
      shouldCreateUser: false,
    },
  });

  if (error) throw error;
  return { sent: true, email: normalizedEmail };
}

export async function verifyAiReviewEmailCode(email, token) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const normalizedToken = String(token || "").trim().replace(/\\s/g, "");
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(normalizedEmail)) {
    throw new Error("Enter a valid email address.");
  }
  if (!/^\\d{6,8}$/.test(normalizedToken)) {
    throw new Error("Enter the verification code from your email.");
  }

  const client = getAiReviewAuthClient();
  const { data, error } = await client.auth.verifyOtp({
    email: normalizedEmail,
    token: normalizedToken,
    type: "email",
  });

  if (error) throw error;
  return data.session;
}

export async function getAiReviewSession() {
  const client = getAiReviewAuthClient();
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function signOutOfAiReviewOnly() {
  const client = getAiReviewAuthClient();
  // Local scope ensures this does not sign the workout app out.
  const { error } = await client.auth.signOut({ scope: "local" });
  if (error) throw error;
}
