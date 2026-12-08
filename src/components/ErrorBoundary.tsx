import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'حدث خطأ غير متوقع.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Application ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          dir="rtl"
          className="min-h-screen bg-[#030712] text-slate-100 flex items-center justify-center p-6"
        >
          <div className="max-w-md w-full rounded-2xl border border-sky-400/25 bg-[#071127] p-6 text-center space-y-4">
            <h1 className="font-display text-xl font-bold text-white">
              حدث خطأ غير متوقع
            </h1>
            <p className="text-sm text-slate-300">
              تعذر إكمال العملية الحالية. يرجى إعادة تحميل الصفحة والمحاولة مرة أخرى.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="cyber-btn-primary min-h-[44px] px-5 py-2.5 rounded-xl font-bold text-sm"
            >
              إعادة تحميل الصفحة
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
