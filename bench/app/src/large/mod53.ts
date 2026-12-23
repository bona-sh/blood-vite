import { calc52 } from "./mod52"
export interface Node53 {
  id: number
  tag: string
  score: number
}

export type Formatter53 = (v: number) => string

export function calc53(x: number): number {
  const base: number = calc52(x) + 53
  return base
}

export function buildNode53(seed: number): Node53 {
  return { id: 53, tag: "large-53", score: calc53(seed) }
}
