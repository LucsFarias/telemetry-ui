import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { TelemetryProvider } from "./context/TelemetryProvider.jsx";
import { PageHeaderProvider } from "./context/PageHeaderContext.jsx";
import AppShell from "./layout/AppShell.jsx";
import RobotDetail from "./pages/RobotDetail.jsx";
import Settings from "./pages/Settings.jsx";
import Log from "./pages/Log.jsx";
import Game from "./pages/Game.jsx";
import Analysis from "./pages/Analysis.jsx";
import Testing from "./pages/Testing.jsx";
import Network from "./pages/Network.jsx";
import MobileControl from "./pages/MobileControl.jsx";
import "./styles/styles.css";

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
