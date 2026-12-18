const fs = require("fs");
const path = require("path");

const appPath = path.join(__dirname, "..", "src", "App.jsx");
const helperPath = path.join(__dirname, "..", "src", "workoutSessionIntegrity.js");
const mediaPath = path.join(__dirname, "..", "build", "static", "media");

if (!fs.existsSync(helperPath)) {
  throw new Error("Workout session integrity helper is missing from src.");
}

const appSource = fs.readFileSync(appPath, "utf8");
if (!appSource.includes('./workoutSessionIntegrity.js')) {
  throw new Error("App.jsx must import the executable .js integrity helper.");
}

const emittedAssets = fs.existsSync(mediaPath)
  ? fs.readdirSync(mediaPath).filter(name => name.includes("workoutSessionIntegrity"))
  : [];

if (emittedAssets.length > 0) {
  throw new Error(
    "Workout integrity helper was emitted as a static asset instead of executable code: " +
    emittedAssets.join(", ")
  );
}

console.log("Workout integrity helper is bundled as executable JavaScript.");
