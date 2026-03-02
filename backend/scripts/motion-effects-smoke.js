#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const EFFECTS = ['none', 'zoom_in', 'ken_burns_classic', 'organic', 'organic_v2'];
const VIDEO_FPS = 30;
const DURATION_SECONDS = 5;

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    args[key] = value;
  }
  return args;
}

async function runRepro({ input, outDir, effect }) {
  const args = [
    path.join(__dirname, 'kenburns-repro.js'),
    '--input',
    input,
    '--effect',
    effect,
    '--seconds',
    String(DURATION_SECONDS),
    '--fps',
    String(VIDEO_FPS),
    '--outDir',
    outDir,
  ];

  return await new Promise((resolve, reject) => {
    const child = spawn('node', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Repro falhou para ${effect} (code ${code})\n${stderr}`));
        return;
      }

      try {
        const jsonStart = stdout.indexOf('{');
        const summary = JSON.parse(stdout.slice(jsonStart));
        resolve(summary);
      } catch (error) {
        reject(
          new Error(
            `Não foi possível parsear saída do repro para ${effect}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
          )
        );
      }
    });
  });
}

function assertSummary(summary) {
  const durationLower = DURATION_SECONDS * 0.95;
  const durationUpper = DURATION_SECONDS * 1.05;

  if (Math.abs(summary.fps - VIDEO_FPS) > 0.01) {
    throw new Error(`FPS inválido para ${summary.effect}: ${summary.fps}`);
  }

  if (summary.durationSeconds < durationLower || summary.durationSeconds > durationUpper) {
    throw new Error(
      `Duração inválida para ${summary.effect}: ${summary.durationSeconds}s (esperado ${durationLower}-${durationUpper}s)`
    );
  }

  if (summary.dup !== 0 || summary.drop !== 0) {
    throw new Error(
      `dup/drop inválido para ${summary.effect}: dup=${summary.dup} drop=${summary.drop}`
    );
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const input = String(args.input || '').trim();
  if (!input || !fs.existsSync(input)) {
    console.error(
      'Uso: node scripts/motion-effects-smoke.js --input /caminho/imagem.png [--outDir /tmp/motion-effects-smoke]'
    );
    process.exit(1);
  }

  const outDir = String(args.outDir || path.join('/tmp', 'motion-effects-smoke'));
  const summaries = [];

  for (const effect of EFFECTS) {
    const summary = await runRepro({ input, outDir, effect });
    assertSummary(summary);
    summaries.push(summary);
  }

  console.log(JSON.stringify({ ok: true, summaries }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
