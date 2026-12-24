import { compute12 } from "./mod12"
export interface Metric13 {
  id: number
  label: string
  value: number
}

export function compute13(n: number): number {
  return compute12(n) + 13
}

export function createMetric13(seed: number): Metric13 {
  return {
    id: 13,
    label: "module-13",
    value: compute13(seed),
  }
}
