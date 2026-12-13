import { useMobileWorkspace } from './hooks/useMobileWorkspace';
import { useSstvSession } from './hooks/useSstvSession';
import { HeaderBar } from './ui/HeaderBar';
import { SettingsModal } from './ui/SettingsModal';
import { ComposerWorkspace } from './ui/composer/ComposerWorkspace';
import { DecoderWorkspace } from './ui/decoder/DecoderWorkspace';
import { CaptureConfirmModal } from './ui/decoder/CaptureConfirmModal';

export function App() {
  const isMobile = useMobileWorkspace();
  const session = useSstvSession(isMobile);

  const showEncode =
    session.workspaceMode === 'encode' ||
    (!isMobile && session.workspaceMode === 'simultaneous');
  const showDecode =
    session.workspaceMode === 'decode' ||
    (!isMobile && session.workspaceMode === 'simultaneous');
  const isSplitDesktop = !isMobile && session.workspaceMode === 'simultaneous';

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[var(--bg-paper)] text-[var(--ink-primary)]">
      <HeaderBar
        isMobile={isMobile}
        workspaceMode={session.workspaceMode}
        onChangeMode={session.setWorkspaceMode}
        audioState={session.audioState}
        onResumeAudio={() => session.engine.resumeFromUserGesture()}
      />

      <main
        className={`safe-x mx-auto w-full flex-1 ${
          isSplitDesktop
            ? 'max-w-[1080px] py-5'
            : session.workspaceMode === 'decode' && !isMobile
              ? 'max-w-[1080px] py-5'
              : 'max-w-[1080px] py-8 md:py-12'
        }`}
      >
        <div
          className={
            isSplitDesktop
              ? 'grid grid-cols-1 gap-8 lg:grid-cols-2 lg:gap-8'
              : 'mx-auto w-full'
          }
        >
          {showEncode && (
            <div className={isSplitDesktop ? 'min-w-0 lg:border-r lg:border-[var(--border-hairline)] lg:pr-10' : 'min-w-0'}>
              <ComposerWorkspace
                engine={session.engine}
                protocol={session.protocol}
                onChangeProtocol={session.setProtocol}
                wefaxIoc={session.wefaxIoc}
                wefaxColor={session.wefaxColor}
                onChangeWefaxMode={session.setWefaxMode}
                wefaxLpm={session.wefaxLpm}
                onChangeWefaxLpm={session.setWefaxLpm}
                isMobile={isMobile}
                workspaceMode={session.workspaceMode}
                txProgress={session.txProgress}
                replyImageUrl={session.replyImageUrl}
                onConsumeReplyImage={session.consumeReplyImageUrl}
                onToast={session.showToast}
              />
            </div>
          )}

          {showDecode && (
            <div className="min-w-0">
              <DecoderWorkspace
                engine={session.engine}
                protocol={session.protocol}
                onChangeProtocol={session.setProtocol}
                isMobile={isMobile}
                workspaceMode={session.workspaceMode}
                audioState={session.audioState}
                rxStatus={session.rxStatus}
                wefaxStatus={session.wefaxStatus}
                wefaxIoc={session.wefaxIoc}
                wefaxColor={session.wefaxColor}
                onChangeWefaxMode={session.setWefaxMode}
                wefaxLpm={session.wefaxLpm}
                onChangeWefaxLpm={session.setWefaxLpm}
                wefaxAutoApt={session.wefaxAutoApt}
                onChangeWefaxAutoApt={session.setWefaxAutoApt}
                activeRxDimensions={session.activeRxDimensions}
                autoVis={session.autoVis}
                onChangeAutoVis={session.setAutoVis}
                txMuteRx={session.txMuteRx}
                onChangeTxMuteRx={session.setTxMuteRx}
                inputGain={session.inputGain}
                onChangeInputGain={session.setInputGain}
                autoSave={session.autoSave}
                onChangeAutoSave={session.setAutoSave}
                inputDevices={session.inputDevices}
                selectedDeviceId={session.selectedDeviceId}
                onSelectDevice={session.setSelectedDeviceId}
                onRefreshDevices={session.refreshDevices}
                gallery={session.gallery}
                onOpenGalleryItem={session.openOrRegisterCapture}
                onUpdateGalleryItem={session.updateCapturedItemImage}
                onDiscardGalleryItem={session.discardCapturedItem}
                onManualCapture={session.manualCaptureCurrent}
                subscribeSpectrum={session.subscribeSpectrum}
                subscribeScanPatch={session.subscribeScanPatch}
                subscribeLiveCanvasReset={session.subscribeLiveCanvasReset}
                subscribeWefaxScanPatch={session.subscribeWefaxScanPatch}
                subscribeWefaxCanvasReset={session.subscribeWefaxCanvasReset}
                onToast={session.showToast}
              />
            </div>
          )}
        </div>
      </main>

      {/* Post-Decode Non-Intrusive Confirmation & Lossless Rescue Modal */}
      {session.pendingConfirm && (
        <CaptureConfirmModal
          item={session.pendingConfirm}
          engine={session.engine}
          onUpdateItem={session.updateCapturedItemImage}
          onSendToComposer={session.sendToComposerReply}
          onDiscard={session.discardCapturedItem}
          onClose={() => session.setPendingConfirm(null)}
          onToast={session.showToast}
        />
      )}

      {/* Global RX Customization & Watermark Settings Modal */}
      <SettingsModal />

      {/* Subtle Minimalist Toast Notification */}
      {session.toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-4 py-2 text-xs tracking-wider text-[var(--ink-primary)] fade-in-subtle md:bottom-6"
        >
          {session.toastMessage}
        </div>
      )}
    </div>
  );
}

export default App;
