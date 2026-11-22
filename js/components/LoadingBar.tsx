import React from "react";
import { useResourceLoading } from "../framework-glue/base";

import "../css/LoadingBar.css";

export function WidgetLoadingBar() {
  let { loading } = useResourceLoading();
  if (loading === null) return null;

  const isComplete = loading >= 1;
  return (
    <div
      className={`neoscope-loading-bar${isComplete ? " is-complete" : ""} WidgetLoadingBar`}
      style={{ width: `${loading * 100}%` }}
    />
  );
}
