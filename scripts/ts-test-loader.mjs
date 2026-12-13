import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const loaderUrl = new URL(import.meta.url);

if (!loaderUrl.searchParams.has('worker')) {
  register(`${loaderUrl.href}?worker=1`, import.meta.url);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file://') && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
    const filePath = fileURLToPath(url);
    const source = readFileSync(filePath, 'utf8');
    const out = ts.transpileModule(source, {
      fileName: filePath,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        esModuleInterop: true,
      },
    });
    return {
      format: 'module',
      shortCircuit: true,
      source: out.outputText,
    };
  }
  return nextLoad(url, context);
}
