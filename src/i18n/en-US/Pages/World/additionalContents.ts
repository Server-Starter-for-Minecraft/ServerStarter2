import { MessageSchema } from 'src/boot/i18n';

export const enAdditionalContents: MessageSchema['additionalContents'] = {
  datapack: 'datapack',
  mod: 'MOD',
  plugin: 'plugin',
  management: '{type} management',
  installed: 'Installed {type}',
  newInstall: 'Install new',
  add: 'Install {type}',
  notInstalled: 'No {type} installed',
  openSaveLocation: 'Open {type} folder (already added)',
  openAllSaveLocation: 'Open {type} folder (They are saved all)',
  install: 'Install',
  installFromZip: 'New install from Zip',
  installFromFolder: 'New install from Folder',
  search: 'Filter by name or description',
  reload: 'Reload from the save location',
  noMatch: 'No contents match the search',
  folder: 'folder',
  failedLoading: 'Failed to load',
  needReboot: 'A server restart is required for the changes to take effect',
  deleteDialog: {
    title: 'Checking delete the {type}',
    desc: 'This world was last played with this {type} and loading it without this {type} could cause corruption!\nDo you really want to delete this?',
    okbtn: 'Yes, delete this',
  },
  failedDeleteDialog: {
    title: 'Delete the {type} that failed to load',
    desc: '"{name}" will be deleted from the save location of this world.\nThe deleted file cannot be restored. Do you want to delete it?',
    okbtn: 'Delete',
  },
  overwriteDialog: {
    title: 'Overwrite the {type} with the same name',
    desc: 'This world already has a {type} with the same name as "{name}".\nDo you want to replace it and install this one?',
    okbtn: 'Replace and install',
  },
};
