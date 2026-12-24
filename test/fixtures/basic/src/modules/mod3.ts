import { compute2 } from "./mod2"
export interface Metric3 {
  id: number
  label: string
  value: number
}

export function compute3(n: number): number {
  return compute2(n) + 3
}

export function createMetric3(seed: number): Metric3 {
  return {
    id: 3,
    label: "module-3",
    value: compute3(seed),
  }
}
