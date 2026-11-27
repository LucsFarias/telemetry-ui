/**
 * ErrorBoundary.jsx
 * Catches a render error in one page so it shows a message instead of blanking
 * the whole app until a reload. AppShell keys it by route, so navigating away
 * resets it; "Try again" re-renders the page in place.
 */

import { Component } from "react";

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("page render error:", error, info?.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="page-error" role="alert">
        <b>This page hit an error.</b>
        <code>{String(error?.message ?? error)}</code>
        <button type="button" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}
