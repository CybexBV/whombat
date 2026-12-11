/**
 * The composer's “+”: a photo from the library, one taken with the camera, or files, each handed to the uploads as
 * the person picked it.
 */
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { Alert, Linking } from 'react-native';
import { fromDocumentAsset, type PickedFile } from '../data/attachments';
import { preparePhotos } from '../data/photoUpload';
import { useI18n, useMobileT } from '../i18n';
import type { AttachChoice } from '../ui/attachments';

export function useAttachPicker(
  add: (files: PickedFile[]) => void,
  onError: (error: unknown) => void,
): (choice: AttachChoice) => void {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  // A camera photo goes up at most 2048px on its longest side, as JPEG (`preparePhotos`); the pickers hand over the
  // file as it is (`quality: 1`), so it is encoded once.
  const addPhotos = async (assets: readonly ImagePicker.ImagePickerAsset[]) => {
    add(await preparePhotos(assets, new Date(), rawLocale));
  };
  const pickPhotos = async () => {
    // The system photo picker: no library permission, no EXIF or location asked for.
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: 10,
      exif: false,
      quality: 1,
    });
    if (result.canceled) return;
    await addPhotos(result.assets);
  };
  // “Take photo”: the system camera app, the camera asked for on first use; the photo goes up like a picked one.
  const takePhoto = async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        tMobile('screens.camera-is-off-for-whombat'),
        tMobile('screens.allow-the-camera-in-your-phones-settings-to'),
        permission.canAskAgain
          ? [{ text: 'OK' }]
          : [
              { text: tMobile('screens2.common.cancel'), style: 'cancel' },
              { text: tMobile('screens2.chat.openSettings'), onPress: () => void Linking.openSettings() },
            ],
      );
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      exif: false,
      quality: 1,
    });
    if (result.canceled) return;
    await addPhotos(result.assets);
  };
  const pickFiles = async () => {
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (result.canceled) return;
    add(result.assets.map(fromDocumentAsset).filter((f): f is PickedFile => f !== null));
  };
  return (choice: AttachChoice) => {
    const pickers = { camera: takePhoto, photos: pickPhotos, files: pickFiles };
    void pickers[choice]().catch((error: unknown) => onError(error));
  };
}
