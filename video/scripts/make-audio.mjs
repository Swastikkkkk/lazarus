import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { execFileSync } from "child_process";
import { join, dirname } from "path";

const [, , propsPath, outPath] = process.argv;

if (!propsPath || !outPath) {
  console.error("Usage: node make-audio.mjs <props.json> <out.json>");
  process.exit(1);
}

const props = JSON.parse(readFileSync(propsPath, "utf-8"));

const voiceMap = {
  triage: "en_US-ryan-medium",
  surgeon: "en_GB-alan-medium",
  nurse: "en_US-amy-medium",
};

const voicesDir = join(process.cwd(), ".voices");
const audioDir = join(process.cwd(), "public", "audio");

if (!existsSync(audioDir)) {
  mkdirSync(audioDir, { recursive: true });
}

function ensureVoice(voice) {
  const onnxPath = join(voicesDir, `${voice}.onnx`);
  if (!existsSync(onnxPath)) {
    console.log(`Downloading voice: ${voice}`);
    execFileSync("python3", ["-m", "piper.download_voices", voice, "--data-dir", voicesDir], {
      stdio: "inherit",
    });
  }
}

function getDurationMs(wavPath) {
  const output = execFileSync("ffprobe", [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    wavPath,
  ], { encoding: "utf-8" });
  return Math.round(parseFloat(output.trim()) * 1000);
}

for (let sceneIndex = 0; sceneIndex < props.script.scenes.length; sceneIndex++) {
  const scene = props.script.scenes[sceneIndex];
  for (let lineIndex = 0; lineIndex < scene.lines.length; lineIndex++) {
    const line = scene.lines[lineIndex];
    const voice = voiceMap[line.speaker];
    ensureVoice(voice);

    const wavFile = `${scene.id}-${lineIndex}.wav`;
    const wavPath = join(audioDir, wavFile);

    console.log(`Generating audio for ${scene.id} line ${lineIndex} (${line.speaker})`);
    execFileSync("python3", [
      "-m", "piper",
      "--model", join(voicesDir, `${voice}.onnx`),
      "--output_file", wavPath,
    ], {
      input: line.text,
      stdio: ["pipe", "inherit", "inherit"],
    });

    const durationMs = getDurationMs(wavPath);

    props.audio.push({
      sceneId: scene.id,
      lineIndex,
      file: wavFile,
      durationMs,
    });
  }
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(props, null, 2));
console.log(`Wrote props with audio to ${outPath}`);