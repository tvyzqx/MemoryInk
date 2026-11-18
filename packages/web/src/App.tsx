import { useAppStore } from './store';
import { useTemplates } from './hooks/useTemplates';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { ImageSidebar } from './components/ImageSidebar';
import { ImportStep } from './components/ImportStep';
import { TemplateStep } from './components/TemplateStep';
import { EditStep } from './components/EditStep';
import { ExportStep } from './components/ExportStep';
import { TemplateEditorStep } from './components/TemplateEditorStep';
import { BookTemplateEditorStep } from './components/BookTemplateEditorStep';

export default function App() {
  useTemplates();
  useKeyboardShortcuts();
  const step = useAppStore((state) => state.step);

  return (
    <div className="app">
      {step !== 'template-editor' && step !== 'book-template-editor' && <Header />}

      {step === 'import' && <ImportStep />}

      {step === 'template' && <TemplateStep />}

      {step === 'template-editor' && <TemplateEditorStep />}

      {step === 'book-template-editor' && <BookTemplateEditorStep />}

      {(step === 'edit' || step === 'export') && (
        <>
          <Sidebar />
          <main className="main-content">
            {step === 'edit' && <EditStep />}
            {step === 'export' && <ExportStep />}
          </main>
          <ImageSidebar />
        </>
      )}
    </div>
  );
}
