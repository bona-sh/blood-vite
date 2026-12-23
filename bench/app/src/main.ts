import "./styles.css"
import { nanoid } from "nanoid"
import data from "./data.json"
import { createMetric1 } from "./modules/mod1"
import { createMetric2 } from "./modules/mod2"
import { createMetric3 } from "./modules/mod3"
import { createMetric4 } from "./modules/mod4"
import { createMetric5 } from "./modules/mod5"
import { createMetric6 } from "./modules/mod6"
import { createMetric7 } from "./modules/mod7"
import { createMetric8 } from "./modules/mod8"
import { createMetric9 } from "./modules/mod9"
import { createMetric10 } from "./modules/mod10"
import { createMetric11 } from "./modules/mod11"
import { createMetric12 } from "./modules/mod12"
import { createMetric13 } from "./modules/mod13"
import { createMetric14 } from "./modules/mod14"
import { createMetric15 } from "./modules/mod15"
import { createMetric16 } from "./modules/mod16"
import { createMetric17 } from "./modules/mod17"
import { createMetric18 } from "./modules/mod18"
import { createMetric19 } from "./modules/mod19"
import { createMetric20 } from "./modules/mod20"

interface AppState {
  sessionId: string
  total: number
  count: number
}

export function renderApp(): AppState {
  const metrics = [createMetric1(1), createMetric2(2), createMetric3(3), createMetric4(4), createMetric5(5), createMetric6(6), createMetric7(7), createMetric8(8), createMetric9(9), createMetric10(10), createMetric11(11), createMetric12(12), createMetric13(13), createMetric14(14), createMetric15(15), createMetric16(16), createMetric17(17), createMetric18(18), createMetric19(19), createMetric20(20)]
  const total = metrics.reduce((acc: number, m: { value: number }) => acc + m.value, 0)
  const state: AppState = {
    sessionId: nanoid(10),
    total,
    count: metrics.length,
  }
  const el = typeof document !== "undefined" ? document.getElementById("app") : null
  if (el) {
    el.innerHTML = `<div class="card"><h1>${data.name}</h1><p>Session: ${state.sessionId}</p><p>Modules: ${state.count}, Total: ${state.total}</p></div>`
  }
  return state
}

renderApp()
