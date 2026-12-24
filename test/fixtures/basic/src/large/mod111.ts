import { calc110 } from "./mod110"
export interface Node111 {
  id: number
  tag: string
  score: number
}

export type Formatter111 = (v: number) => string

export function calc111(x: number): number {
  const base: number = calc110(x) + 111
  return base
}

export function buildNode111(seed: number): Node111 {
  return { id: 111, tag: "large-111", score: calc111(seed) }
}
