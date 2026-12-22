export type DocType = 'note' | 'essay' | 'walkthrough';

export interface RepoConfig { owner: string; repo: string; branch: string }
export interface DocMeta {
  title: string;
  type: DocType;
  summary: string;
  tags: string[];
  category: string;
  createdAt: string;
  updatedAt: string;
  deleted?: boolean;
}
export interface DocEntry extends DocMeta {
  path: string;
  sha: string;
  wordCount: number;
  imageCount: number;
  language: string;
  thumbnail?: string;
  searchText: string;
}
export interface Attachment { path: string; blob: Blob; name: string }
export interface Overlay { entry: DocEntry; markdown: string; commit: string; images: Attachment[] }
export interface PublicIndex { version: 1; commit: string; entries: DocEntry[] }
export interface Draft {
  id: string;
  path: string;
  meta: DocMeta;
  body: string;
  attachments: Attachment[];
  baseSha?: string;
  savedAt: string;
  job?: import('./publish').PublishJob;
}
