import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  dedup,
  meshopt,
  prune,
  quantize,
  textureCompress,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHARS = path.join(ROOT, 'public', 'assets', 'characters');

async function main() {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.encoder': MeshoptEncoder,
      'meshopt.decoder': MeshoptDecoder,
    });

  for (const file of ['zombie.glb', 'soldier.glb']) {
    const full = path.join(CHARS, file);
    const before = (await fs.stat(full)).size;
    const doc = await io.read(full);
    const clipsBefore = doc.getRoot().listAnimations().map((a) => a.getName());
    const skinsBefore = doc.getRoot().listSkins().length;

    await doc.transform(
      dedup(),
      prune(),
      textureCompress({
        encoder: sharp,
        targetFormat: 'webp',
        resize: [384, 384],
        quality: 74,
        effort: 6,
      }),
      quantize(),
      meshopt({ encoder: MeshoptEncoder, level: 'high' })
    );

    const clipsAfter = doc.getRoot().listAnimations().map((a) => a.getName());
    const skinsAfter = doc.getRoot().listSkins().length;
    if (clipsAfter.length < clipsBefore.length || skinsAfter < skinsBefore) {
      throw new Error(
        `${file} lost clips (${clipsBefore.length}->${clipsAfter.length}) or skins (${skinsBefore}->${skinsAfter})`
      );
    }

    const out = await io.writeBinary(doc);
    if (out.length < before) {
      await fs.writeFile(full, out);
      console.log(
        `[char] ${file}: ${(before / 1024).toFixed(0)}KB -> ${(out.length / 1024).toFixed(0)}KB (skins=${skinsAfter}, clips=${clipsAfter.join(',')})`
      );
    } else {
      console.log(`[char] ${file}: kept ${(before / 1024).toFixed(0)}KB`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
