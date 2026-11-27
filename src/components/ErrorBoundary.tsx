import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected error',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('UI ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-sc-bg text-white flex items-center justify-center p-6 select-none">
          <div className="max-w-md w-full rounded-sc-card border border-sc-border-strong bg-sc-surface p-6 text-center space-y-4 shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-red-500/15 border border-red-500/30 flex items-center justify-center mx-auto text-red-400">
              <AlertTriangle size={22} />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-white">Произошла ошибка интерфейса</h2>
              <p className="text-xs text-sc-text-secondary break-words">{this.state.errorMessage}</p>
            </div>
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-sc bg-sc-accent px-4 py-2 text-xs font-bold text-sc-text-on-accent hover:bg-sc-accent-hover transition-colors"
            >
              <RotateCcw size={14} />
              <span>Перезагрузить</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
