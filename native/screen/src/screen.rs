//! One connection to one server, from the first byte to the last.

use ironrdp_connector::connection_activation::{
    ConnectionActivationFactory, ConnectionActivationSequence, ConnectionActivationState,
};
use ironrdp_connector::credssp::{CredsspAuth, CredsspSequence};
use ironrdp_connector::sspi::credssp::TsRequest;
use ironrdp_connector::sspi::generator::GeneratorState;
use ironrdp_connector::{
    BitmapConfig, ClientConnector, Config, ConnectionResult, ConnectorError, ConnectorErrorKind, Credentials,
    DesktopSize, Sequence, ServerName,
};
use ironrdp_core::WriteBuf;
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_input::{Database, MouseButton, MousePosition, Operation, Scancode, WheelRotations};
use ironrdp_pdu::geometry::InclusiveRectangle;
use ironrdp_pdu::rdp::capability_sets::{MajorPlatformType, RailSupportLevel, client_codecs_capabilities};
use ironrdp_pdu::rdp::client_info::{PerformanceFlags, TimezoneInfo};
use ironrdp_pdu::{Action, PduHint, RDP_HINT, gcc};
use ironrdp_session::image::DecodedImage;
use ironrdp_session::{ActiveStage, ActiveStageBuilder, ActiveStageOutput, SessionError};
use serde::Deserialize;

use crate::picture::{self, Changed};

/// Whom to be, and where.
#[derive(Deserialize)]
pub struct Given {
    /// The name that somebody typed, which the server has to be.
    pub host: String,
    pub domain: Option<String>,
    pub username: String,
    pub password: String,
    pub width: u16,
    pub height: u16,
    /// Only finds out whether the server believes the password. No session begins.
    #[serde(default)]
    pub check: bool,
}
/// What somebody does at the screen.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Input {
    /// A place on the keyboard, whatever is printed there: the scan code, and whether it goes down.
    Key(u16, bool),
    /// A letter that may be on no key. It goes down and up again.
    Text(String),
    Move(u16, u16),
    /// The number that browsers give it, and whether it goes down.
    Button(u8, bool),
    /// How far, and whether that is up and down.
    Wheel(i16, bool),
    /// Nobody holds anything any more. The window lost the keyboard, perhaps.
    Release,
}
/// What has to happen now.
#[derive(Debug, PartialEq)]
pub enum Say {
    /// These bytes go to the server.
    Send(Vec<u8>),
    /// From here on everything is encrypted. Then `secured` says with which certificate.
    Secure,
    /// The server believed the password.
    Believed,
    /// There is a screen, and this is how large it is.
    Ready(u16, u16),
    /// It is over, in a way that the server wanted.
    Over(String),
    /// It is over: a short name for why, and what was said about it.
    Failed(&'static str, String),
}
struct Active {
    stage: ActiveStage,
    image: DecodedImage,
    keys: Database,
    changed: Changed,
    again: ConnectionActivationFactory,
    /// The server starts over, with another size perhaps.
    restart: Option<ConnectionActivationSequence>,
}
enum Stage {
    Begin(Box<ClientConnector>),
    /// Nothing is read until the connection is encrypted.
    Waiting(Box<ClientConnector>),
    Proving(Box<ClientConnector>, Box<CredsspSequence>),
    Joining(Box<ClientConnector>),
    Active(Box<Active>),
    Over,
}
pub struct Screen {
    host: String,
    check: bool,
    stage: Stage,
    /// Bytes of the server that are not a whole message yet.
    read: Vec<u8>,
    says: Vec<Say>,
}
enum Problem {
    Connector(ConnectorError),
    Session(SessionError),
    Own(&'static str, String),
}
impl From<ConnectorError> for Problem {
    fn from(error: ConnectorError) -> Self {
        Self::Connector(error)
    }
}
impl From<SessionError> for Problem {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}
impl From<ironrdp_core::DecodeError> for Problem {
    fn from(error: ironrdp_core::DecodeError) -> Self {
        Self::Own("protocol", error.to_string())
    }
}
/// Every reason in one line, from the outside in.
fn chain(error: &dyn core::error::Error) -> String {
    let mut text = error.to_string();
    let mut next = error.source();
    while let Some(one) = next {
        text = format!("{text}: {one}");
        next = one.source();
    }
    text
}
impl Problem {
    fn say(self) -> Say {
        match self {
            Self::Own(code, text) => Say::Failed(code, text),
            Self::Session(error) => Say::Failed("protocol", chain(&error)),
            Self::Connector(error) => {
                let code = match error.kind() {
                    ConnectorErrorKind::AccessDenied => "denied",
                    ConnectorErrorKind::Credssp(error) if refused(error) => "denied",
                    ConnectorErrorKind::Credssp(_) => "unproven",
                    ConnectorErrorKind::Negotiation(_) => "negotiation",
                    _ => "protocol",
                };
                Say::Failed(code, chain(&error))
            }
        }
    }
}
/// A server says with a code of Windows that it does not know somebody, or not with this password.
fn refused(error: &ironrdp_connector::sspi::Error) -> bool {
    use ironrdp_connector::sspi::ErrorKind;
    error.nstatus.is_some() || matches!(error.error_type, ErrorKind::LogonDenied | ErrorKind::UnknownCredentials)
}

impl Screen {
    pub fn new(given: Given) -> Self {
        let Given { host, domain, username, password, width, height, check } = given;
        // The port that a client was at means nothing to anybody, and only this one knows it.
        let connector = ClientConnector::new(
            config(domain, username, password, DesktopSize { width, height }),
            ([127, 0, 0, 1], 0).into(),
        );
        let mut screen =
            Self { host, check, stage: Stage::Begin(Box::new(connector)), read: Vec::new(), says: Vec::new() };
        screen.go_on();
        screen
    }
    /// What has to happen, in this order.
    pub fn says(&mut self) -> Vec<Say> {
        core::mem::take(&mut self.says)
    }
    pub fn read(&mut self, bytes: &[u8]) {
        self.read.extend_from_slice(bytes);
        self.go_on();
    }
    /// The connection is encrypted now. This is the certificate of the server, in DER.
    pub fn secured(&mut self, certificate: &[u8]) {
        let Stage::Waiting(mut connector) = core::mem::replace(&mut self.stage, Stage::Over) else {
            return;
        };
        connector.mark_security_upgrade_as_done();
        let begun = self.prove(connector, certificate);
        self.settle(begun);
        self.go_on();
    }

    fn settle(&mut self, result: Result<(), Problem>) {
        if let Err(problem) = result {
            self.stage = Stage::Over;
            self.says.push(problem.say());
        }
    }
    fn go_on(&mut self) {
        loop {
            match self.step() {
                Ok(true) => {}
                Ok(false) => return,
                Err(problem) => return self.settle(Err(problem)),
            }
        }
    }
    fn send(&mut self, bytes: &[u8]) {
        if !bytes.is_empty() {
            self.says.push(Say::Send(bytes.to_vec()));
        }
    }
    /// One message of the server, or one that needs none. False when more bytes have to come first.
    fn step(&mut self) -> Result<bool, Problem> {
        match core::mem::replace(&mut self.stage, Stage::Over) {
            Stage::Begin(mut connector) => {
                if connector.should_perform_security_upgrade() {
                    self.says.push(Say::Secure);
                    self.stage = Stage::Waiting(connector);
                    return Ok(false);
                }
                let more = self.lead(connector.as_mut())?;
                self.stage = Stage::Begin(connector);
                Ok(more)
            }
            Stage::Waiting(connector) => {
                self.stage = Stage::Waiting(connector);
                Ok(false)
            }
            Stage::Proving(connector, mut sequence) => {
                let Some(hint) = sequence.next_pdu_hint() else {
                    self.believed(connector, *sequence)?;
                    return Ok(true);
                };
                let Some(message) = whole(&mut self.read, hint)? else {
                    self.stage = Stage::Proving(connector, sequence);
                    return Ok(false);
                };
                if let Some(request) = sequence.decode_server_message(&message)? {
                    self.answer(&mut sequence, request)?;
                }
                self.stage = Stage::Proving(connector, sequence);
                Ok(true)
            }
            Stage::Joining(mut connector) => {
                if connector.should_perform_multitransport() {
                    // It offers a second way over UDP. This one does.
                    let mut out = WriteBuf::new();
                    connector.skip_multitransport(&mut out)?;
                    self.send(out.filled());
                    self.stage = Stage::Joining(connector);
                    return Ok(true);
                }
                let more = self.lead(connector.as_mut())?;
                match connector.state.take_outcome() {
                    Some(outcome) => {
                        let result = outcome.into_connected()?;
                        self.stage = Stage::Active(Box::new(self.begin(result)));
                    }
                    None => self.stage = Stage::Joining(connector),
                }
                Ok(more)
            }
            Stage::Active(mut active) => {
                let more = self.live(&mut active)?;
                if let Some(more) = more {
                    self.stage = Stage::Active(active);
                    return Ok(more);
                }
                Ok(false)
            }
            Stage::Over => Ok(false),
        }
    }
    /// Lets a part of the protocol take its next step.
    fn lead(&mut self, sequence: &mut dyn Sequence) -> Result<bool, Problem> {
        let mut out = WriteBuf::new();
        if let Some(hint) = sequence.next_pdu_hint() {
            let Some(message) = whole(&mut self.read, hint)? else {
                return Ok(false);
            };
            sequence.step(&message, None, &mut out)?;
        } else {
            sequence.step_no_input(&mut out)?;
        }
        self.send(out.filled());
        Ok(true)
    }

    fn prove(&mut self, connector: Box<ClientConnector>, certificate: &[u8]) -> Result<(), Problem> {
        use x509_cert::der::Decode as _;
        // Without this step nobody knows who is at the other end, and the password would go to whoever is.
        if !connector.should_perform_credssp() {
            let why = "The server does not ask for Network Level Authentication.";
            return Err(Problem::Own("negotiation", why.to_owned()));
        }
        let certificate = x509_cert::Certificate::from_der(certificate)
            .map_err(|error| Problem::Own("protocol", format!("The certificate cannot be read: {error}")))?;
        let key = certificate.tbs_certificate().subject_public_key_info().subject_public_key.raw_bytes().to_vec();
        let name = ServerName::new(self.host.clone());
        let (mut sequence, first) = CredsspSequence::init_for_connector(&connector, name, key, CredsspAuth::Ntlm)?;
        self.answer(&mut sequence, first)?;
        self.stage = Stage::Proving(connector, Box::new(sequence));
        Ok(())
    }
    fn answer(&mut self, sequence: &mut CredsspSequence, request: TsRequest) -> Result<(), Problem> {
        let state = {
            let mut work = sequence.process_ts_request(request);
            match work.start() {
                GeneratorState::Completed(state) => {
                    state.map_err(|error| ConnectorError::new("CredSSP", ConnectorErrorKind::Credssp(error)))?
                }
                GeneratorState::Suspended(_) => {
                    let why = "The server wants Kerberos, which this does not speak.";
                    return Err(Problem::Own("negotiation", why.to_owned()));
                }
            }
        };
        let mut out = WriteBuf::new();
        sequence.handle_process_result(state, &mut out)?;
        self.send(out.filled());
        Ok(())
    }
    fn believed(&mut self, mut connector: Box<ClientConnector>, sequence: CredsspSequence) -> Result<(), Problem> {
        connector.complete_credssp(sequence)?;
        self.says.push(Say::Believed);
        if !self.check {
            self.stage = Stage::Joining(connector);
        }
        Ok(())
    }

    fn begin(&mut self, result: ConnectionResult) -> Active {
        let DesktopSize { width, height } = result.desktop_size;
        self.says.push(Say::Ready(width, height));
        Active {
            stage: ActiveStageBuilder {
                static_channels: result.static_channels,
                user_channel_id: result.user_channel_id,
                io_channel_id: result.io_channel_id,
                message_channel_id: result.message_channel_id,
                share_id: result.share_id,
                compression_type: result.compression_type,
                enable_server_pointer: result.enable_server_pointer,
                pointer_software_rendering: result.pointer_software_rendering,
            }
            .build(),
            image: DecodedImage::new(PixelFormat::RgbA32, width, height),
            keys: Database::new(),
            changed: Changed::default(),
            again: result.activation_factory,
            restart: None,
        }
    }
    /// Nothing when it is over.
    fn live(&mut self, active: &mut Active) -> Result<Option<bool>, Problem> {
        if let Some(mut sequence) = active.restart.take() {
            let more = self.lead(&mut sequence)?;
            if let ConnectionActivationState::Finalized {
                desktop_size,
                share_id,
                static_channel_chunk_size,
                enable_server_pointer,
                pointer_software_rendering,
                ..
            } = sequence.connection_activation_state()
            {
                let DesktopSize { width, height } = desktop_size;
                active.stage.reactivate(
                    sequence.io_channel_id(),
                    sequence.user_channel_id(),
                    share_id,
                    enable_server_pointer,
                    pointer_software_rendering,
                    static_channel_chunk_size,
                );
                if (width, height) != (active.image.width(), active.image.height()) {
                    active.image = DecodedImage::new(PixelFormat::RgbA32, width, height);
                    active.changed = Changed::default();
                    self.says.push(Say::Ready(width, height));
                }
            } else {
                active.restart = Some(sequence);
            }
            return Ok(Some(more));
        }
        let Some(message) = whole(&mut self.read, &RDP_HINT)? else {
            return Ok(Some(false));
        };
        let action = Action::from_fp_output_header(message[0]).map_err(|number| {
            Problem::Own("protocol", format!("There is no kind of message with the number {number}."))
        })?;
        let outputs = active.stage.process(&mut active.image, action, &message, None)?;
        Ok(self.happened(active, outputs).then_some(true))
    }
    /// False when it is over.
    fn happened(&mut self, active: &mut Active, outputs: Vec<ActiveStageOutput>) -> bool {
        for output in outputs {
            match output {
                ActiveStageOutput::ResponseFrame(bytes) => self.send(&bytes),
                ActiveStageOutput::GraphicsUpdate(area) => active.changed.add(area),
                ActiveStageOutput::DeactivateAll => active.restart = Some(active.again.create()),
                ActiveStageOutput::Terminate(reason) => {
                    self.says.push(Say::Over(reason.description()));
                    return false;
                }
                ActiveStageOutput::ServerRedirection(_) => {
                    let why = "The server sends everybody to another one. Use the address of that one.";
                    self.says.push(Say::Failed("redirected", why.to_owned()));
                    return false;
                }
                // The pointer is drawn into the picture, so a recording shows it as well.
                _ => {}
            }
        }
        true
    }

    /// Somebody does something. Before there is a screen, nobody can.
    pub fn input(&mut self, inputs: Vec<Input>) {
        let Stage::Active(mut active) = core::mem::replace(&mut self.stage, Stage::Over) else {
            return;
        };
        let result = self.type_in(&mut active, inputs);
        match result {
            Ok(true) => self.stage = Stage::Active(active),
            Ok(false) => {}
            Err(problem) => self.settle(Err(problem)),
        }
    }
    fn type_in(&mut self, active: &mut Active, inputs: Vec<Input>) -> Result<bool, Problem> {
        // While the server starts over it takes nothing.
        if active.restart.is_some() {
            return Ok(true);
        }
        let mut events = Vec::new();
        for input in inputs {
            let does = match input {
                Input::Key(code, true) => vec![Operation::KeyPressed(Scancode::from_u16(code))],
                Input::Key(code, false) => vec![Operation::KeyReleased(Scancode::from_u16(code))],
                Input::Text(text) => text
                    .chars()
                    .flat_map(|one| [Operation::UnicodeKeyPressed(one), Operation::UnicodeKeyReleased(one)])
                    .collect(),
                Input::Move(x, y) => vec![Operation::MouseMove(MousePosition {
                    x: x.min(active.image.width().saturating_sub(1)),
                    y: y.min(active.image.height().saturating_sub(1)),
                })],
                Input::Button(number, down) => MouseButton::from_web_button(number)
                    .map(|button| match down {
                        true => Operation::MouseButtonPressed(button),
                        false => Operation::MouseButtonReleased(button),
                    })
                    .into_iter()
                    .collect(),
                Input::Wheel(units, vertical) => {
                    vec![Operation::WheelRotations(WheelRotations { is_vertical: vertical, rotation_units: units })]
                }
                Input::Release => {
                    events.extend(active.keys.release_all());
                    continue;
                }
            };
            events.extend(active.keys.apply(does));
        }
        let outputs = active.stage.process_fastpath_input(&mut active.image, &events)?;
        Ok(self.happened(active, outputs))
    }

    /// Whether anything changed since `draw`.
    pub fn is_changed(&self) -> bool {
        matches!(&self.stage, Stage::Active(active) if !active.changed.is_empty())
    }
    /// What changed since it was asked last, as pictures.
    pub fn draw(&mut self) -> Vec<Vec<u8>> {
        let Stage::Active(active) = &mut self.stage else {
            return Vec::new();
        };
        let areas: Vec<InclusiveRectangle> = active.changed.take();
        areas.iter().filter_map(|area| picture::of(&active.image, area)).collect()
    }
}
/// Takes a whole message out, when there is one. Those that nobody waits for are thrown away.
fn whole(read: &mut Vec<u8>, hint: &dyn PduHint) -> Result<Option<Vec<u8>>, Problem> {
    while let Some((wanted, length)) = hint.find_size(read)? {
        if length == 0 || length > LONGEST {
            return Err(Problem::Own("protocol", format!("A message of {length} bytes.")));
        }
        if read.len() < length {
            break;
        }
        let message = read.drain(..length).collect();
        if wanted {
            return Ok(Some(message));
        }
    }
    Ok(None)
}
/// Longer than any message can be. Nobody gets to fill the memory by promising one.
const LONGEST: usize = 1 << 20;

fn config(domain: Option<String>, username: String, password: String, desktop_size: DesktopSize) -> Config {
    #[expect(deprecated, reason = "the old field has to be there, and the new one wins")]
    Config {
        desktop_size,
        monitor_layout: None,
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_extended_layout: None,
        relative_mouse_input: false,
        enable_tls: false,
        enable_credssp: true,
        enable_standard_rdp_security: false,
        credentials: Credentials::UsernamePassword { username, password },
        domain,
        client_build: 0,
        client_name: "hirz".to_owned(),
        keyboard_type: gcc::KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        keyboard_functional_keys_count: 12,
        keyboard_layout: 0,
        connection_type: gcc::ConnectionType::Lan,
        ime_file_name: String::new(),
        bitmap: Some(BitmapConfig {
            // Small letters stay sharp, in the page and in the recording.
            lossy_compression: false,
            color_depth: 32,
            codecs: client_codecs_capabilities(&["remotefx:off"]).unwrap_or_default(),
            drawing_orders: false,
        }),
        dig_product_id: String::new(),
        client_dir: String::new(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
        platform: MajorPlatformType::UNSPECIFIED,
        hardware_id: None,
        request_data: None,
        autologon: true,
        enable_audio_playback: false,
        enable_audio_capture: false,
        redirect_multiple_audio_devices: false,
        audio_playback_mode: Some(ironrdp_connector::AudioPlaybackMode::Disabled),
        performance_flags: PerformanceFlags::default() | PerformanceFlags::DISABLE_WALLPAPER,
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        dynamic_time_zone: None,
        compression_type: None,
        enable_server_pointer: true,
        pointer_software_rendering: true,
        multitransport_flags: None,
        support_dyn_vc_gfx_protocol: false,
        rdp_version: gcc::RdpVersion::V10_12,
    }
}
