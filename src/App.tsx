import { useEffect, useState } from 'react';
import { useMobileWorkspace } from './hooks/useMobileWorkspace';
import { useSstvSession } from './hooks/useSstvSession';
import { useTheme } from './theme';
import { HeaderBar } from './ui/HeaderBar';
import { SettingsModal } from './ui/SettingsModal';
import { AdjustWorkspace } from './ui/adjust/AdjustWorkspace';
import { ComposerWorkspace } from './ui/composer/ComposerWorkspace';
import { isAvoxaReceiving } from './ui/decoder/AvoxaLiveCanvas';
import { DecoderWorkspace } from './ui/decoder/DecoderWorkspace';
import { Win95ConfirmDialog } from './ui/win95/Win95ConfirmDialog';
import { Win95Shell } from './ui/win95/Win95Shell';

export function App() {
  const isMobile = useMobileWorkspace();
  const session = useSstvSession();
  const { isWin95 } = useTheme();

  const showEncode = session.workspaceMode === 'encode';
  const showDecode = session.workspaceMode === 'decode';
  const showAdjust = session.workspaceMode === 'adjust';
  /** The decoder has locked on to a transmission. */
  const receiving =
    session.protocol === 'avoxa'
      ? isAvoxaReceiving(session.avoxaStatus)
      : session.protocol === 'wefax'
        ? session.wefaxStatus.state === 'phasing' || session.wefaxStatus.state === 'receiving'
        : session.rxStatus.state === 'receiving';

  // Latch mount state so switching Encode <-> Decode <-> Adjust NEVER unmounts
  // ComposerWorkspace (preserving all Konva layers, edits & undo stack) or
  // DecoderWorkspace (preserving live scanlines, Cubehelix waterfall & background RX).
  const [encodeMounted, setEncodeMounted] = useState(showEncode);
  const [decodeMounted, setDecodeMounted] = useState(showDecode);
  const [pendingEncodeFiles, setPendingEncodeFiles] = useState<File[] | null>(null);
  const [pendingDecodeFile, setPendingDecodeFile] = useState<File | null>(null);

  useEffect(() => {
    if (showEncode) setEncodeMounted(true);
  }, [showEncode]);

  useEffect(() => {
    if (showDecode || session.audioState.micActive) setDecodeMounted(true);
  }, [showDecode, session.audioState.micActive]);

  const isDesktopAdjustSingleScreen = !isMobile && showAdjust;

  const workspaces = (
    <div
      className={
        isDesktopAdjustSingleScreen
          ? 'mx-auto w-full desk:flex desk:min-h-0 desk:flex-1 desk:flex-col desk:overflow-hidden'
          : 'mx-auto w-full'
      }
    >
      {encodeMounted && (
        <div className={showEncode ? 'min-w-0' : 'hidden'}>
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
            txVolume={session.txVolume}
            onChangeTxVolume={session.setTxVolume}
            txProgress={session.txProgress}
            replyImageUrl={session.replyImageUrl}
            onConsumeReplyImage={session.consumeReplyImageUrl}
            pendingImageFiles={pendingEncodeFiles}
            onConsumePendingImageFiles={() => setPendingEncodeFiles(null)}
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
            audioState={session.audioState}
            receiving={receiving}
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
            pendingAudioFile={pendingDecodeFile}
            onConsumePendingAudioFile={() => setPendingDecodeFile(null)}
            onToast={session.showToast}
          />
        </div>
      )}

      {showAdjust && (
        <div
          className={
            isDesktopAdjustSingleScreen
              ? 'min-w-0 desk:flex desk:min-h-0 desk:flex-1 desk:flex-col desk:overflow-hidden'
              : 'min-w-0'
          }
        >
          <AdjustWorkspace
            item={session.activeAdjustItem}
            gallery={session.gallery}
            engine={session.engine}
            avoxaRestoreProgress={session.avoxaRestoreProgress}
            onSelectItem={session.selectAdjustItem}
            onImportImage={session.importExternalImage}
            onUpdateItem={session.updateCapturedItemImage}
            onUpdateAvoxaItem={session.updateAvoxaItemImage}
            onUpdateRotation={session.updateCapturedItemRotation}
            onSendToComposer={session.sendToComposerReply}
            onDiscard={session.discardCapturedItem}
            onGoToDecode={() => session.setWorkspaceMode('decode')}
            onToast={session.showToast}
          />
        </div>
      )}
    </div>
  );

  return (
    <>
      {isWin95 ? (
        <Win95Shell
          isMobile={isMobile}
          workspaceMode={session.workspaceMode}
          onChangeMode={session.setWorkspaceMode}
          protocol={session.protocol}
          onChangeProtocol={session.setProtocol}
          hasUnreadAdjust={session.hasUnreadAdjust}
          audioState={session.audioState}
          receiving={receiving}
          galleryCount={session.gallery.length}
          txVolume={session.txVolume}
          onChangeTxVolume={session.setTxVolume}
          lockBodyScroll={isDesktopAdjustSingleScreen}
          onResumeAudio={() => session.engine.resumeFromUserGesture()}
          onToggleLiveRx={() => void session.toggleLiveRx()}
          onImportEncodeFiles={(files) => {
            session.setWorkspaceMode('encode');
            setPendingEncodeFiles(files);
          }}
          onImportDecodeAudio={(file) => {
            session.setWorkspaceMode('decode');
            setPendingDecodeFile(file);
          }}
          onImportAdjustImage={(file) => {
            session.setWorkspaceMode('adjust');
            void session.importExternalImage(file);
          }}
          onToast={session.showToast}
        >
          {workspaces}
        </Win95Shell>
      ) : (
        <div
          className={`flex min-h-[100dvh] flex-col bg-[var(--bg-paper)] text-[var(--ink-primary)] ${
            isDesktopAdjustSingleScreen ? 'desk:h-[100dvh] desk:overflow-hidden' : ''
          }`}
        >
          <HeaderBar
            workspaceMode={session.workspaceMode}
            onChangeMode={session.setWorkspaceMode}
            hasUnreadAdjust={session.hasUnreadAdjust}
            audioState={session.audioState}
            receiving={receiving}
            onResumeAudio={() => session.engine.resumeFromUserGesture()}
          />

          <main
            className={`mx-auto w-full flex-1 ${
              isDesktopAdjustSingleScreen
                ? 'max-w-none px-3 py-2.5 desk:flex desk:min-h-0 desk:flex-col desk:overflow-hidden desk:px-4 desk:py-3'
                : showAdjust || !isMobile
                  ? 'safe-x max-w-[1080px] py-5'
                  : 'safe-x max-w-[1080px] py-8 md:py-12'
            }`}
          >
            {workspaces}
          </main>
        </div>
      )}

      {/* Global RX Customization & Watermark Settings Modal */}
      <SettingsModal />

      {/* Windows 95 Theme Switch Confirmation Dialog */}
      <Win95ConfirmDialog />

      {/* Subtle Minimalist Toast Notification */}
      {session.toastMessage && (
        <div
          role="status"
          aria-live="polite"
          data-w95-toast="true"
          className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-4 py-2 text-xs tracking-wider text-[var(--ink-primary)] fade-in-subtle md:bottom-6"
        >
          {session.toastMessage}
        </div>
      )}
    </>
  );
}

export default App;
