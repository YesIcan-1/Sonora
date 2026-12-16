import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import MiniRecorder from "./MiniRecorder";
import "./styles/mini.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MiniRecorder />
  </StrictMode>,
);
