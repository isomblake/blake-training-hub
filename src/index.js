import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

class StartupErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Training Hub render failure:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <main style={{ minHeight: '100vh', boxSizing: 'border-box', padding: 24, background: '#06060b', color: '#f5f5f5', fontFamily: 'system-ui, sans-serif' }}>
          <h2 style={{ color: '#f0a45d' }}>Training Hub couldn't start</h2>
          <p style={{ lineHeight: 1.5 }}>The app hit a startup error. Your saved workout data has not been changed by this screen.</p>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: 12, borderRadius: 8, background: '#17171f', color: '#f5b5b5', fontSize: 12 }}>{this.state.error?.message || String(this.state.error)}</pre>
          <p style={{ color: '#aaa', fontSize: 12 }}>Please share a screenshot of this message with support.</p>
        </main>
      );
    }
    return this.props.children;
  }
}

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <StartupErrorBoundary>
    <App />
  </StartupErrorBoundary>
);
