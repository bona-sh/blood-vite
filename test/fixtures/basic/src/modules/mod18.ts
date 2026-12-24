import { compute17 } from "./mod17"
export interface Metric18 {
  id: number
  label: string
  value: number
}

export function compute18(n: number): number {
  return compute17(n) + 18
}

export function createMetric18(seed: number): Metric18 {
  return {
    id: 18,
    label: "module-18",
    value: compute18(seed),
  }
}
