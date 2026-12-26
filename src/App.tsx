import { useEffect, useState } from 'react';
import { useMobileWorkspace } from './hooks/useMobileWorkspace';
import { useSstvSession } from './hooks/useSstvSession';
import { HeaderBar } from './ui/HeaderBar';
import { SettingsModal } from './ui/SettingsModal';
import { AdjustWorkspace } from './ui/adjust/AdjustWorkspace';
import { ComposerWorkspace } from './ui/composer/ComposerWorkspace';
import { DecoderWorkspace } from './ui/decoder/DecoderWorkspace';

export function App() {
  const isMobile = useMobileWorkspace();
  const session = useSstvSession(isMobile);

  const showEncode =
    session.workspaceMode === 'encode' ||
    (!isMobile && session.workspaceMode === 'simultaneous');
  const showDecode =
    session.workspaceMode === 'decode' ||
    (!isMobile && session.workspaceMode === 'simultaneous');
  const showAdjust = session.workspaceMode === 'adjust';
  const isSplitDesktop = !isMobile && session.workspaceMode === 'simultaneous';

  // Latch mount state so switching Encode <-> Decode <-> Adjust NEVER unmounts
  // ComposerWorkspace (preserving all Konva layers, edits & undo stack) or
  // DecoderWorkspace (preserving live scanlines, Cubehelix waterfall & background RX).
  const [encodeMounted, setEncodeMounted] = useState(showEncode);
  const [decodeMounted, setDecodeMounted] = useState(showDecode);

  useEffect(() => {
    if (showEncode) setEncodeMounted(true);
  }, [showEncode]);

  useEffect(() => {
    if (showDecode || session.audioState.micActive) setDecodeMounted(true);
  }, [showDecode, session.audioState.micActive]);

  const isDesktopAdjustSingleScreen = !isMobile && showAdjust;

  return (
    <div
      className={`flex min-h-[100dvh] flex-col bg-[var(--bg-paper)] text-[var(--ink-primary)] ${
        isDesktopAdjustSingleScreen ? 'lg:h-[100dvh] lg:overflow-hidden' : ''
      }`}
    >
      <HeaderBar
        isMobile={isMobile}
        workspaceMode={session.workspaceMode}
        onChangeMode={session.setWorkspaceMode}
        hasUnreadAdjust={session.hasUnreadAdjust}
        audioState={session.audioState}
        onResumeAudio={() => session.engine.resumeFromUserGesture()}
      />

      <main
        className={`mx-auto w-full flex-1 ${
          isDesktopAdjustSingleScreen
            ? 'max-w-none px-3 py-2.5 lg:flex lg:min-h-0 lg:flex-col lg:overflow-hidden lg:px-4 lg:py-3'
            : isSplitDesktop || showAdjust || (session.workspaceMode === 'decode' && !isMobile)
              ? 'safe-x max-w-[1080px] py-5'
              : 'safe-x max-w-[1080px] py-8 md:py-12'
        }`}
      >
        <div
          className={
            isDesktopAdjustSingleScreen
              ? 'mx-auto w-full lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-hidden'
              : isSplitDesktop
                ? 'grid grid-cols-1 gap-8 lg:grid-cols-2 lg:gap-8'
                : 'mx-auto w-full'
          }
        >
          {encodeMounted && (
            <div
              className={
                showEncode
                  ? isSplitDesktop
                    ? 'min-w-0 lg:border-r lg:border-[var(--border-hairline)] lg:pr-10'
                    : 'min-w-0'
                  : 'hidden'
              }
            >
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

          {decodeMounted && (
            <div className={showDecode ? 'min-w-0' : 'hidden'}>
              <DecoderWorkspace
                engine={session.engine}
                protocol={session.protocol}
                onChangeProtocol={session.setProtocol}
                isMobile={isMobile}
                workspaceMode={session.workspaceMode}
                audioState={session.audioState}
                rxStatus={session.rxStatus}
                wefaxStatus={session.wefaxStatus}
                avoxaStatus={session.avoxaStatus}
                subscribeAvoxaPicture={session.subscribeAvoxaPicture}
                onShowAvoxaPicture={session.publishAvoxaPicture}
                avoxaRestoreProgress={session.avoxaRestoreProgress}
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
                avoxaAutoRestore={session.avoxaAutoRestore}
                onChangeAvoxaAutoRestore={session.setAvoxaAutoRestore}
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

          {showAdjust && (
            <div
              className={
                isDesktopAdjustSingleScreen
                  ? 'min-w-0 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-hidden'
                  : 'min-w-0'
              }
            >
              <AdjustWorkspace
                item={session.activeAdjustItem}
                gallery={session.gallery}
                engine={session.engine}
                audioState={session.audioState}
                avoxaRestoreProgress={session.avoxaRestoreProgress}
                onSelectItem={session.selectAdjustItem}
                onImportImage={session.importExternalImage}
                onUpdateItem={session.updateCapturedItemImage}
                onUpdateAvoxaItem={session.updateAvoxaItemImage}
                onSendToComposer={session.sendToComposerReply}
                onDiscard={session.discardCapturedItem}
                onGoToDecode={() => session.setWorkspaceMode('decode')}
                onToast={session.showToast}
              />
            </div>
          )}
        </div>
      </main>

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
