import * as React from "react";
import { createNeoscopeRenderer, createNeoscopeStore, field, event, command } from "./framework-glue/base";

import "./css/HelloButton.css";

/*************************************************************************
 *  === ImageViewer MODEL ===
 *************************************************************************/
const Model = {
  value: field(0),
  click: event<(value: number) => void>(),
  onIncrement: command<(amount: number) => void>(),
};

const [createHelloStore, useHelloStore] = createNeoscopeStore(Model, {
  actions: (set) => ({
    inc(amount: number = 1) {
      set((state) => ({ value: state.value + amount }));
    },
  }),
});

/*************************************************************************
 *  === ImageViewer COMPONENT ===
 *************************************************************************/
const HelloButton = () => {
  const { value, inc, click, onIncrement } = useHelloStore();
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
