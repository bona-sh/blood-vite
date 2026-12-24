import { calc164 } from "./mod164"
export interface Node165 {
  id: number
  tag: string
  score: number
}

export type Formatter165 = (v: number) => string

export function calc165(x: number): number {
  const base: number = calc164(x) + 165
  return base
}

export function buildNode165(seed: number): Node165 {
  return { id: 165, tag: "large-165", score: calc165(seed) }
}
