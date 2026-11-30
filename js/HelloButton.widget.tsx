import * as React from "react";
import { createNeoscopeRenderer, createNeoscopeStore, field, event, command, model } from "./framework-glue/base";

import "./css/HelloButton.css";

/*************************************************************************
 *  === ImageViewer MODEL ===
 *************************************************************************/
const HelloButtonSchema = model({
  value: field(0),
  click: event<(value: number) => void>(),
  onIncrement: command<(amount: number) => void>(),
  inc(amount: number = 1) {
    this.set({ value: this.get().value + amount });
  },
});

const [createHelloStore, helloStore] = createNeoscopeStore(HelloButtonSchema);

/*************************************************************************
 *  === ImageViewer COMPONENT ===
 *************************************************************************/
const HelloButton = () => {
  const { value, inc, click, onIncrement } = helloStore.use();
  function handleClick() {
    inc();
    click(value + 1);
  }
  onIncrement((amount) => inc(amount));

  return (
    <div className="neoscope">
      <button onClick={handleClick}>count is {value}</button>
    </div>
  );
};

export default createNeoscopeRenderer(() => <HelloButton />, createHelloStore);
