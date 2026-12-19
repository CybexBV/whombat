/** A release scans each hub download on its own thread so large files cannot stall the runner. */
import { parentPort, workerData } from 'node:worker_threads';
import { scanSkillDirectory } from '@whombat/agent-runtime/skills-scan';

if (parentPort) {
  const { dir, options } = workerData;
  parentPort.postMessage(await scanSkillDirectory(dir, options));
}
