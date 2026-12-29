export const readingKey: string
export const resumeKey: string
export const readingLimit: number
export type Line = { path: number[]; offset: number; y: number }
export type Bookmark = 0 | { messageId: string; index: number; y: number; line?: Line; scrollTop: number }
export function isBookmark(value: unknown): value is Bookmark
export function bookmarks(json: string | null | undefined): Record<string, unknown>
export function mergeBookmarks(
  json: string | null | undefined,
  delta: Record<string, Bookmark | null>,
): string
