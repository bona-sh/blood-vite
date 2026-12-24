import { compute4 } from "./mod4"
export interface Metric5 {
  id: number
  label: string
  value: number
}

export function compute5(n: number): number {
  return compute4(n) + 5
}

export function createMetric5(seed: number): Metric5 {
  return {
    id: 5,
    label: "module-5",
    value: compute5(seed),
  }
}
