import React from 'react';

type StoryboardErrorBoundaryProps = {
  children: React.ReactNode;
  onReset?: () => void;
};

type StoryboardErrorBoundaryState = {
  hasError: boolean;
  message: string;
};

export class StoryboardErrorBoundary extends React.Component<
  StoryboardErrorBoundaryProps,
  StoryboardErrorBoundaryState
> {
  state: StoryboardErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): StoryboardErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Erro inesperado ao renderizar a tela.',
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('[StoryboardErrorBoundary] render failure:', error, errorInfo);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-gray-950 text-white flex items-center justify-center px-4">
        <div className="w-full max-w-lg rounded-2xl border border-red-500/40 bg-red-900/15 p-6 text-center">
          <h2 className="text-lg font-semibold text-red-300">Falha ao carregar a interface</h2>
          <p className="mt-2 text-sm text-red-100/90">{this.state.message}</p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="mt-4 px-4 py-2 text-sm font-bold rounded-lg bg-red-600 hover:bg-red-500 text-white"
          >
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }
}

