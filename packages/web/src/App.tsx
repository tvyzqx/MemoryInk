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
import { MasterDialog } from './components/MasterDialog';
import { MobileEditor } from './components/MobileEditor';
import { NoticeBar } from './components/NoticeBar';
import { useIsPhone } from './hooks/useMediaQuery';

export default function App() {
  useTemplates();
  useKeyboardShortcuts();
  const step = useAppStore((state) => state.step);
  const isPhone = useIsPhone();

  // phones: the editor fills the screen (own top bar, tools in bottom sheets)
  if (isPhone && step === 'edit') {
    return (
      <div className="app app-phone-editor">
        <MobileEditor />
        <MasterDialog />
        <NoticeBar />
      </div>
    );
  }

  return (
    <div className="app">
      {step !== 'template-editor' && step !== 'book-template-editor' && <Header />}

      {step === 'import' && <ImportStep />}

      {step === 'template' && <TemplateStep />}

      {step === 'template-editor' && <TemplateEditorStep />}

      {step === 'book-template-editor' && <BookTemplateEditorStep />}

      {(step === 'edit' || step === 'export') && (
        <>
          {!isPhone && <Sidebar />}
          <main className={`main-content${step === 'edit' ? ' main-content-edit' : ''}`}>
            {step === 'edit' && <EditStep />}
            {step === 'export' && <ExportStep />}
          </main>
          {!isPhone && <ImageSidebar />}
          <MasterDialog />
        </>
      )}
      <NoticeBar />
    </div>
  );
}
