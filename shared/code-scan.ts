import type { DisplayCitation } from './analysis.js';

export interface SourceSymbol {
  name: string;
  kind: 'class' | 'function';
  line: number;
  endLine: number;
  children: SourceSymbol[];
}

export type FileScan = {
  language: string;
  symbols: SourceSymbol[];
  status: 'complete' | 'partial' | 'unsupported' | 'unavailable';
} & (
  { lines: number; nonBlankLines: number } |
  { lines: null; nonBlankLines: null }
);

export interface FileNode {
  type: 'file';
  path: string;
  name: string;
  readable: boolean;
  description?: string;
  sources?: DisplayCitation[];
  bytes?: number;
  codeScan?: FileScan;
}

export interface DirectoryNode {
  type: 'directory';
  path: string;
  name: string;
  children: (DirectoryNode | FileNode)[];
  fileCount: number;
  title?: string;
  kind?: string;
  description?: string;
  detail?: string;
  highlights?: string[];
  entry?: string | null;
  sources?: DisplayCitation[];
  warnings?: string[];
}

export type ScannedFile = Pick<FileNode, 'path' | 'name' | 'readable'> & FileScan;

export interface ScannedDirectory {
  path: string;
  name: string;
  files: ScannedFile[];
}

export interface CodeScanInventory {
  directories: ScannedDirectory[];
}

export interface CodeScanProject {
  tree: DirectoryNode;
  codeScan?: CodeScanInventory;
}

export interface ScanProgress {
  processed: number;
  total: number;
}
