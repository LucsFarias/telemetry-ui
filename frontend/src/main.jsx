import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { TelemetryProvider } from "./TelemetryProvider.jsx";
import { PageHeaderProvider } from "./PageHeaderContext.jsx";
import AppShell from "./AppShell.jsx";
import RobotDetail from "./RobotDetail.jsx";
import Settings from "./Settings.jsx";
import Log from "./Log.jsx";
import Game from "./Game.jsx";
import Analysis from "./Analysis.jsx";
import Testing from "./Testing.jsx";
import Network from "./Network.jsx";
import MobileControl from "./MobileControl.jsx";
import "./styles.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <TelemetryProvider>
      <PageHeaderProvider>
        <BrowserRouter>
          <Routes>
            {/* phone driver: full screen, outside the desktop shell */}
            <Route path="/drive" element={<MobileControl />} />
            <Route path="/drive/:id" element={<MobileControl />} />
            <Route element={<AppShell />}>
              <Route path="/" element={<Game />} />
              <Route path="/game" element={<Game />} />
              <Route path="/analysis" element={<Analysis />} />
              <Route path="/testing" element={<Testing />} />
              <Route path="/robot/:id" element={<RobotDetail />} />
              <Route path="/log" element={<Log />} />
              <Route path="/network" element={<Network />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </PageHeaderProvider>
    </TelemetryProvider>
  </StrictMode>,
);
